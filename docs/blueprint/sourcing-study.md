# Allocating a research budget

26 December 2026. Controlled simulation of candidate ordering. No customer data, paid provider calls, deliverability measurements or conversion outcomes.

## Which account should come next?

A seller seeking verified people gets little value from a budget spent entirely confirming companies. We compared two ways to order the same checks. The first verifies all companies, reads all eligible people lists and processes profiles one per firm in rounds. The current worker prioritizes the first verified profile at a confirmed firm before opening another. Subsequent profiles remain spread across firms.

Each check reads evidence at its original position. Skipping a suppressed or inconsistent identity never shifts a different person into a paid slot. One request can consume at most the lesser of the quote ceiling and the remaining run budget. An uncertain answer halts the run until a decision is recorded. Controls and review are described in [Recurring research](../operations/schedules.md).

For a search of `a` companies and `n` people per company, the lookup count is bounded by

```text
industry search + a × (1 + people search + enrichment × n)
```

Each search flag and enrichment flag is zero or one. There are at most 71 calls per run. Multiply by the per-call cap, take the lower of this amount and the run cap, then multiply by the approved run count to obtain the lifetime bound. At the largest permitted settings the bound is $532.50. All arithmetic uses integer micro-USD. A zero-price route still reserves a one micro-USD ceiling until its receipt arrives.

## Paired results

The [reproducible simulation](../../tests/research-plan-simulation.test.ts) generated provider answers in advance for 10,000 paired scenarios. It varies candidate count, profile limit, budget, eligibility, employer conflicts and stale job titles. Each pair uses the same underlying companies and responses. The simulation uses the public list prices observed on 26 December. Searches are free in the model, confirmed domains cost 740 micro-USD and profiles cost 855. Live prices can differ.

| Measure | All companies first | First qualified person first |
| --- | ---: | ---: |
| Accounts with at least one verified profile | 26,127 | 30,572 |
| Verified profiles | 48,057 | 51,699 |
| Runs without a qualified account | 2,732 | 1,231 |
| Calls | 153,596 | 152,431 |
| Simulated cost | $85.624265 | $85.615580 |

The current ordering won 3,109 pairs, tied 6,870 and lost 21. Average additional reviewable accounts per run were 0.4445. A normal approximation using paired differences gives a 95% interval of 0.4295 to 0.4595 under the simulator's assumptions. This measures variation under the fixed model. It cannot quantify provider uncertainty, biased sourcing or real buyer interest.

An upper bound with advance knowledge counts only firms with a valid profile, then limits them by the integer number of 1,595 micro-USD pairs the budget buys. Across these scenarios that bound is 32,565 accounts. The current policy reaches 93.9% of it. The comparison does not prove optimality. A later failed profile can consume a budget that would have worked better at another company.

Run `SCALAR_MEASURE_PLANS=1 pnpm exec vitest run --silent=false --reporter=verbose tests/research-plan-simulation.test.ts` to reproduce the counts. The ordinary test runs a smaller deterministic sample. Separate [database tests](../../tests/research-plan.test.ts) cover authorization, holds, replays and concurrent workers. Before expanding actual use, measure review acceptance, corrected identity, complaints, meetings and confirmed revenue per dollar with a held-out cohort.
