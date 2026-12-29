# Scalar inside Admetos

Scalar gives sellers and authorized agents a shared sales record, project queue and evidence trail. Admetos controls who may act, which workspace is active, and what can be spent. The interface should make those boundaries apparent before the next consequential action.

| Area | Reader's next decision | Pattern |
| --- | --- | --- |
| CRM > Views | Which rows and fields matter? | Filterable table, sticky identity, named views and a review sheet |
| CRM > Workbooks | What would this change or cost? | Input grid, computed columns, per-row issue, revision history and compact change list |
| Sales desk > Projects | Who owns the next step? | Dependency order, lease status, claim and report |
| Research and mail | What evidence permits this action? | Source, price, permission, expiry, receipt and stop control |
| Operations and Settings | What needs attention? | Grouped checks, resource links, timestamps and recovery actions |

Start with [visual direction](taste.md), [color roles](colors.md), [type](typography.md) and [interaction](style.md). Keep [Scalar's brand specification](../../DESIGN.md) for public pages and the existing icon set. The [platform map](../blueprint/README.md) describes the boundary between the product and its services.

## Reproduce the design contract

1. Build the pinned [design system](https://github.com/mosnin/admetos-design-system/tree/52e236c80f67f16c048420946c698e085ddf2c21) with `npm run build:packages` in its repository.
2. In Scalar run `node scripts/sync-admetos-tokens.mjs /path/to/admetos-design-system --check`. It verifies the commit, both CSS digests and all exported roles. An intentional upgrade needs review of the generated CSS and the bridge aliases.
3. Run `pnpm exec vitest run tests/admetos-tokens.test.ts`. Exercise light, dark, mobile and keyboard sessions with the [lab](../../scripts/admetos-lab/verify.mjs).
4. Compare CRM, Workbooks and Operations against their prior state. Verify the focus ring, crowded toolbar, money precision, long labels, copy, empty results, stale data and revoked access. Check at least 320 and 1440 CSS pixels.

The design system build is only needed to refresh or verify upstream tokens. Scalar ships a checked-in subset. Rendering and deployment need no private package download or hosted font.
