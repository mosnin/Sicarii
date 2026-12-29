# Layout and interaction

Keep the navigation attached to the window and the work in one panel. Align the page name, current view and local actions. Group filters above the data and put selection actions next to the count. A sheet can hold one inspection, edit or review. Return to the initiating control when it closes.

## Geometry

Use the Admetos four-pixel step. Common gaps use `--ads-space-1` through `--ads-space-4`. Keep a compact 32px control and a 40px row as the starting point. Shared buttons and inputs use `--ads-radius-kit-inner` and bounded lists use `--ads-radius-review-inbox-row`. Reserve the large surface radius for the shell. Keep thin rules between rows.

Use `Button`, `Input`, `Textarea`, `Choice`, `Checkbox` and `Sheet`. Use only the Scalar Jiggicons required by [the repository](../../AGENTS.md) for functional controls. Keep decorative symbols out of labels and summaries. Use the real Scalar asset for the brand.

## Workbooks

- Start with a table on wide screens. Pin the first column and header during comparison. Sorting, hiding columns and filtering alter the visible export. Show clearly when write operations include the whole selection.
- At the compact breakpoint, switch to stacked records with field labels and values together. Keep the record detail and editable inputs available. Allow the user to keep the table, list or automatic behavior for that workbook.
- Preserve arrow navigation, Home, End, resize by keyboard, focused text editing, explicit inspection and native copy. Never move the caret while someone is navigating a text field.
- Use a quiet highlight for changed order and transition only between real states. Reduced motion removes optional travel. No action waits for animation or audio. Use existing opt-in cues for important events.
- Show the exact failed row or input. Keep failed edits available. Retry must preserve request identity. Warn about lost inputs before switching revisions. Recalculate before accepting changed evidence.
- Run the [browser checks](../../scripts/admetos-lab/workbook-browser.mjs) for selection, editing, keyboard, cost, archive and role behavior. Recheck input focus, the final visible row and the mobile footer with the on-screen keyboard on a physical device.
