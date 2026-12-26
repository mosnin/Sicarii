# Where do autonomous workflows need an operator?

26 December 2026 | Synthetic controls | **Cost target missed**

The experiment asks whether explicit checks can prevent an agent acting on stale or incomplete evidence, and how often the agent needs help. It exercises the two reference agents in Agent Core Pro. Neither reference agent calls Scalar. A separate [signed application test](../../scripts/admetos-lab/README.md) checks the software. Production savings, accuracy and customer outcomes remain unmeasured.

## Measures

The [workflow definitions](../../scripts/benchmarks/agent-workflows.json) describe a paid task, a verified receipt, an employer link and a requeue. The expanded experiment adds a submission, a commercial correction, a lease and a shared object. Each has a known state, policy and explicit preconditions. The simulator varies missing values, thresholds, mismatches, interrupted actions and retries. Tool names in this file describe simulator roles. Use the installation manifest to discover the actual tools.

| Trial set | Workflow groups | Held-out cases | Baseline passes | Reference passes | Gain in percentage points | Group sign probability |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial | 4 | 59 | 53 | 59 | 10.17 | 0.0625 |
| Expanded | 8 | 114 | 103 | 114 | 9.65 | 0.00390625 |

The first study had too few groups. We kept all four original groups, added four, retained the random seed and kept the limits fixed. This makes the second study exploratory. The two studies share cases. The larger study included 260 cases across all splits and 2,680 trials across both arms. A case must pass the repeated runs. Repetitions add robustness checks but do not increase the sample size for the comparison.

All eight groups improved. Agent Core resampled groups with replacement 3,000 times and recomputed the paired pass-rate difference. The central 95% of those draws ranged from 7.76 to 11.82 percentage points. The one-sided sign probability is 1 / 256 under independent, exchangeable signs for the eight groups. Similar conditions and a shared simulator can correlate the groups. The interval describes this designed set of controls. It cannot establish the gain for customers or a particular model. The two reviewers were simulated.

## What drives the cost

The expanded reference arm made 570 original holdout attempts. It resolved 55 by acting or informing correctly and escalated 80. A correct refusal can pass a case without counting as an autonomous resolution. The baseline had no qualifying resolutions, so a price ratio between the two arms is undefined.

The inputs were $0.03 per request, $0.01 per tool unit, no model charges and $2 per handoff. These are scenario assumptions. The reference arm used 625 tool units. They and the requests cost $23.35, and handoffs cost $160. The total of $183.35 divided by 55 is about **$3.33 per resolution**. The $1 goal allows $31.65 for human review, or $0.395625 per handoff at the same volume. At a fixed $2 per review, at most 15 such reviews would fit.

Keep every required approval and disputed effect separate. Group the evidence that a reviewer needs, reuse valid receipts, skip work the caller cannot complete and measure time per decision. The cost target gives no grounds to waive an authorization. Re-estimate on an approved sample with measured review time, labor cost, token and provider charges, outcome latency and failures.

## Reproduce

Use Python 3 and Agent Core Pro at `89032f3b99e2bc22b1795d90995b0d96d647a344`. Choose a new private directory. This demo creates local signing material. Retain only the aggregate assessment and the definitions when sharing results.

```sh
core=../agent-core-pro/agent_core.py
trial=$(mktemp -d)
python3 -B "$core" workflow demo --workers 2 \
  --definition "$PWD/scripts/benchmarks/agent-workflows.json" "$trial/expanded"
python3 -B "$core" workflow audit "$trial/expanded" --keyring "$trial/expanded"
```

For the initial experiment keep only the first four definitions. The audit verifies the simulated run. Both assessments withheld approval. Before a release, run the application against a controlled provider and have independent reviewers examine real, permissioned decisions.
