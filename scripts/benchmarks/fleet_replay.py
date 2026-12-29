"""Pair identical synthetic sales queues using the local Mathematics Pro SDK.

Run with python3 scripts/benchmarks/fleet_replay.py ../pro/mathematics.
The simulation includes no people, provider calls, real prices or email.
"""

import argparse
import json
from pathlib import Path
from random import Random
import sys

PROFILES = {
    "pilot": (32, 48, 5, 5, 4),
    "team": (300, 96, 15, 18, 12),
    "fleet": (2400, 180, 48, 44, 36),
    "review_outage": (2400, 180, 48, 44, 36),
    "overload": (8000, 200, 64, 55, 36),
}


def packet(profile, seed, policy):
    rng = Random(seed)
    size, horizon, research, qualify, review = PROFILES[profile]
    costs = {"evidence": 8, "qualify": 2, "review": 4}
    capacity = {"evidence": research, "qualify": qualify, "review": review}
    pools = {}
    for name, maximum in capacity.items():
        available = [maximum - rng.randrange(max(1, maximum // 6)) for _ in range(horizon)]
        if profile == "review_outage" and name == "review":
            available[30:60] = [1] * 30
        pools[name] = dict(available=available, price=[costs[name]] * horizon, reserve=1)
    jobs = []
    for n in range(size):
        high_touch = rng.random() < 0.25
        arrival = rng.randrange(max(2, horizon // 3)) if n % 5 else 0
        # Only purely local checks may retry here. An unresolved payment or
        # external action always needs review and has no automatic replay.
        steps = [
            dict(pool="evidence", width=1, retry_delay=0, handoff=1),
            dict(
                pool="qualify",
                width=2 if high_touch else 1,
                retry_delay=2 if rng.random() < 0.1 else 0,
                handoff=1,
            ),
            dict(pool="review", width=3 if high_touch else 1, retry_delay=0, handoff=1),
        ]
        jobs.append(
            dict(
                id=f"brief_{n}",
                group="complex" if high_touch else "standard",
                arrival=arrival,
                value=1,
                steps=steps,
            )
        )
    sensor_age = [0] * horizon
    if profile == "review_outage":
        sensor_age[35:38] = [None, 2, 3]
    return dict(
        schema="math.request.v1",
        id=f"{profile}_{seed}_{policy}",
        caller="scalar",
        objective="simulate_system",
        scope="sales_review",
        evidence=dict(basis="synthetic", source="sales_v1"),
        units=dict(quantity="briefs", cost="credits", time="interval"),
        horizon=horizon,
        data=dict(
            initial=0,
            pools=pools,
            jobs=jobs,
            policy=policy,
            threshold=review * 3,
            sensor_age=sensor_age,
            max_age=1,
            budget=size * 20,
            peak_limit=size,
            tail_limit=horizon * 3 // 4,
        ),
    )


def compact(d):
    totals = d["totals"]
    return dict(
        completed=totals["completed"],
        unfinished=totals["unfinished"],
        p95=totals["p95"],
        brief_intervals=totals["age_sum"],
        peak=d["peak"],
        cost=d["spent"],
        retries=d["retries"],
        groups={
            name: {k: g[k] for k in ("p95", "maximum", "completed", "unfinished", "age_sum")}
            for name, g in d["groups"].items()
        },
    )


def capacity_bounds(request):
    """Necessary capacity to finish all jobs, even with zero handoff time."""
    d = request["data"]
    result = {}
    for pool, spec in d["pools"].items():
        total = sum(n - spec["reserve"] for n in spec["available"])
        demand = sum(
            s["width"] * (1 + int(bool(s["retry_delay"])))
            for j in d["jobs"]
            for s in j["steps"]
            if s["pool"] == pool
        )
        result[pool] = dict(demand=demand, capacity=total, shortfall=max(0, demand - total))
    return result


def group_results(rows):
    rollup = []
    for profile in PROFILES:
        for policy in ("backfill", "feedback"):
            trials = [r for r in rows if r["profile"] == profile and r["policy"] == policy]

            def mean(key, f):
                return sum(f(t[key]) for t in trials) / len(trials)

            reasons = {
                reason: sum(reason in t["issues"] for t in trials)
                for reason in sorted({r for t in trials for r in t["issues"]})
            }
            groups = {}
            for group in ("complex", "standard"):
                counts = [
                    t["candidate"]["groups"][group]["completed"]
                    - t["baseline"]["groups"][group]["completed"]
                    for t in trials
                ]
                groups[group] = dict(
                    completed_delta_range=[min(counts), max(counts)],
                    p95_breaches=sum("tail_limit" in t["harm"].get(group, []) for t in trials),
                    relative_regressions=sum(
                        any(f != "tail_limit" for f in t["harm"].get(group, [])) for t in trials
                    ),
                )
            rollup.append(
                dict(
                    profile=profile,
                    policy=policy,
                    seeds=len(trials),
                    issues=reasons,
                    groups=groups,
                    review=sum(t["decision"] == "review" for t in trials),
                    unfinished_at_stop=sum(t["censored"] for t in trials),
                    mean={
                        k: dict(
                            p95=mean(k, lambda r: r["p95"]), completed=mean(k, lambda r: r["completed"])
                        )
                        for k in ("baseline", "candidate")
                    },
                )
            )
    return rollup


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mathpro", type=Path)
    parser.add_argument("--seeds", type=int, default=4)
    parser.add_argument("--summary", action="store_true", help="Omit individual runs.")
    args = parser.parse_args()
    if not 1 <= args.seeds <= 100:
        parser.error("Use 1 to 100 seeds.")
    sys.path.insert(0, str(args.mathpro.resolve()))
    from mathpro.api import evaluate, VERSION

    rows = []
    for profile in PROFILES:
        for seed in range(args.seeds):
            paired = None
            for policy in ("backfill", "feedback"):
                request = packet(profile, seed, policy)
                answer = evaluate(request)
                if answer["status"] not in ("hold", "review") or answer["external_action_authorized"]:
                    raise ValueError(answer.get("reason"))
                result = answer["result"]
                before = compact(result["baseline"])
                after = compact(result["candidate"])
                if paired is None:
                    paired = result["workload_sha256"]
                assert paired == result["workload_sha256"]
                for case in (before, after):
                    assert case["completed"] + case["unfinished"] == PROFILES[profile][0]
                rows.append(
                    dict(
                        profile=profile,
                        seed=seed,
                        workload=paired,
                        policy=policy,
                        capacity_bounds=capacity_bounds(request),
                        tail_limit=request["data"]["tail_limit"],
                        decision=answer["status"],
                        issues=result["issues"],
                        harm=result["harm"],
                        censored=result["age_censored"],
                        baseline=before,
                        candidate=after,
                    )
                )
    print(
        json.dumps(
            dict(
                engine="Mathematics Pro " + VERSION,
                basis="synthetic",
                price_unit="normalized credits",
                resources=list(PROFILES),
                summary=group_results(rows),
                results=[] if args.summary else rows,
            ),
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
