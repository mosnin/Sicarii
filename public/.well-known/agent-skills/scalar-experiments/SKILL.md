---
name: scalar-experiments
description: Compare subjects and openers, preserve reply attribution and avoid optimizing for noise.
---

# Evaluate message variants

Define the eligible audience, one change, observation window, buying outcome and stop rules with a person. Respect every consent, sender and suppression rule in the outbound guide. Never generate activity to improve metrics.

1. Read `list_variant_stats` by segment and kind. Report sends and attributed replies together. Exclude unobserved outcomes from claims of certainty. Zero sends means no evidence.
2. Write a grounded alternative with `sales_sources`. Check `lint_email` and `review_email`. With authorization, `create_variant` adds a SUBJECT or OPENER to the chosen pool. Do not mix segments or kinds.
3. `select_variant` draws from a Beta distribution per candidate, with parameters 1 + replies and 1 + sends - replies. It picks the largest draw. The highest observed rate may differ. Neither result proves causal lift.
4. If the chosen text fails any check, hold it. Preserve the chosen variant ID only for text actually used. Log a confirmed external send exactly once with `log_outreach` and variantId when needed. Never log a draft, uncertain send or action already recorded by another route.
5. Use `sales_campaign_outcomes` for direct replies, interest and opt-outs per campaign first send. Reconcile period activity with `numbers_summary` and deals with `pipeline_metrics`. Avoid counting the same reply twice. Check for immature cohorts and changes in mix. Pause harmful tests.
6. Return raw counts, window, unresolved outcomes and one next decision. For causal claims request a preregistered randomized holdout and a fixed decision rule.
