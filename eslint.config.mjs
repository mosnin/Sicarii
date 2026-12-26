import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "website/.astro/**",
    "website/dist/**",
    "public/scalar-site/**",
    "next-env.d.ts",
    // Prisma client, written by `prisma generate`.
    "src/generated/**",
    // Jiggicons components, written by scripts/sync-jiggicons.mjs (gitignored).
    "src/components/jiggicons/**",
    // Vendored static assets for the ritual framework site, not app code.
    ".ritual/**",
    // The Admetos conformance kit, a generated build copied verbatim by
    // scripts/vendor-admetos-conformance.mjs; its hash is checked in tests.
    "tests/support/admetos-conformance/**",
    // Vendored chart engine from the metrics-01 registry component. Registry
    // code, not authored here; kept intact so upstream updates stay diffable.
    "src/components/charts/**",
    // Vendored shark-registry UI primitives, installed during the marketing
    // upgrade and kept as a staged kit behind this list. They are unreachable
    // from any page (tree-shaken out of the bundle) and left intact so upstream
    // stays diffable. Prune deliberately when adopting or dropping the kit.
    // Remove a file from this list the moment we edit it for real use.
    "src/components/ui/chart.tsx",
    "src/components/ui/dialog.tsx",
    "src/components/ui/editable.tsx",
    "src/components/ui/file-upload.tsx",
    "src/components/ui/hint.tsx",
    "src/components/ui/hover-card.tsx",
    "src/components/ui/image-cropper.tsx",
    "src/components/ui/number-input.tsx",
    "src/components/ui/pagination.tsx",
    "src/components/ui/radio-group.tsx",
    "src/components/ui/sidebar.tsx",
    // Vendored Forge UI illustration set (@forgeui registry), installed as the
    // source library for the logged-out site's illustrations. Unreachable from
    // any page; the adapted, token-correct versions actually rendered live in
    // src/components/marketing/illustrations/ and are NOT ignored. Kept intact
    // so upstream stays diffable - see illustration.md for the catalog and the
    // adaptation contract. Prune deliberately when a wave lands or is dropped.
    "src/components/forgeui/**",
  ]),
]);

export default eslintConfig;
