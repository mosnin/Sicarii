# What a sales workspace should feel like

A rep should be able to keep the account name, cost ceiling, source and consequence of a change in view together. An operator reviewing a fleet should see the queue, who can act and what is blocking work. Both can use the same sales records.

| Reference | Apply in Scalar |
| --- | --- |
| [Linear](https://linear.app/) | Keep navigation quiet and let the work occupy the largest continuous surface. |
| [GitHub Issues](https://github.com/features/issues) | Use familiar, stable labels, selectable rows, meaningful links, visible history and precise state names. |
| [Scalar record table](../blueprint/record-table.md) | Compare fields horizontally. Keep the selected records visible for a bulk edit. |
| [Admetos library](https://github.com/mosnin/admetos-design-system/tree/52e236c80f67f16c048420946c698e085ddf2c21) | Take the compact, accessible tokens, group actions by consequence and use one plane of data. |

Use the [signed browser check](../../scripts/admetos-lab/workbook-browser.mjs) to reproduce the visual references. Compare `Workbook-preview`, `Workbook-320`, `Workbook-cost` and `Workbook-member`. Only disposable data belongs in the reference images.

## Acceptance

- At a glance an operator can distinguish a proposed change, a saved run and a CRM update.
- A missing work address remains missing. Show the reason alongside the value.
- Tables carry the hierarchy. Use tint for selection and words for status.
- Keep illustrations, gradients, monograms, decorative glyphs, spinning counters and nested tiles out of new sales workflows. Reuse Scalar's mark and existing functional controls.
- Desktop and narrow layouts expose the same decisions. A mobile view must make the price and the action legible together.
- Sign-off requires a human to try their own data and content lengths. Passing a screenshot check alone cannot provide it.
