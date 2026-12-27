# Workspace color roles

The [generated CSS](../../vendor/admetos/tokens.css) is the numeric source. [The bridge](../../src/app/workspace-theme.css) scopes the aliases to pages with a signed shell. The Admetos compact export at `52e236c8` sets the dark canvas, panel and raised neutral channels to 8, 18 and 29 respectively. Use the compiled mode even when an older design guide lists different dark levels.

| Job | Admetos role | Use |
| --- | --- | --- |
| Navigation, page, inset and floating surfaces | `--ads-surface-canvas`, `--ads-surface-panel`, `--ads-surface-raised`, `--ads-surface-overlay` | Separate navigation, data, hover and choices. Reserve shadows for floating layers. |
| Name, description, secondary detail | `--ads-content-primary`, `--ads-content-muted`, `--ads-content-supporting` | Keep all three readable on every working surface. |
| Selection | `--ads-color-selection-selected` and `--ads-content-selected` | Add selected or checked state. The row itself remains legible. |
| Action | `--ads-action-background`, `--ads-action-hover`, `--ads-action-foreground` | A neutral fill for the primary commitment on the current surface. |
| Border | `--ads-border-default`, `--ads-border-divider`, `--ads-border-subtle` | The first identifies controls. The other two separate groups and adjacent rows. |
| Focus | `--ads-focus-color` and `--ads-focus-width` | Keep a continuous outline on the actual focus target. |
| Status | `--ads-status-positive-ink`, `--ads-status-negative-ink` | Use text as well as tone. Show what came back or what failed. |
| Information, warning and harm | `--ads-color-activity-information`, `--ads-color-activity-attention`, `--ads-color-activity-danger` | Use for small status text across panel, canvas, overlay and raised surfaces. |

## Reading and charts

Use a neutral axis and labeled quantities. Show the denominator and interval when comparing rates. Do not rely on red and green to communicate a change. Reserve baby blue for Scalar's identity, selected controls and links with the existing ink role. Never put white text on the Scalar blue fill.

The [contrast tests](../../tests/admetos-tokens.test.ts) linearize the sRGB channels and check WCAG relative luminance in both modes. Normal text requires 4.5 to 1, and field edges and focus require 3 to 1. The light status warning ink measures 4.24 to 1 on raised surfaces. Use the activity attention role there, which measures 5.55 to 1. A decorative divider cannot be the only cue that a control exists.
