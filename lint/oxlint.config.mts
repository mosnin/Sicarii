// `pnpm lint:ds`: applies the design-system baseline on top of .oxlintrc.json, so existing
// violations are counted per file and only new ones fail. A JSON config cannot
// read another file, which is why this wrapper exists. It lives here because
// oxlint allows one config file per directory; .oxlintrc.json stays the root
// config editors and a plain `npx oxlint` read.
// Rewrite the baseline after fixing violations: `pnpm lint:ds:baseline`.
import { defineConfig, type OxlintConfig } from "oxlint";
import { withBaseline } from "outtrue";
import recommended from "outtrue/configs/recommended.json" with { type: "json" };
import rc from "../.oxlintrc.json" with { type: "json" };
import baseline from "./design-system-baseline.json" with { type: "json" };

// JSON imports widen "error" to string, so the two configs are typed here.
// The rule options in .oxlintrc.json teach the rules about Jiggicons: the icon
// folder sits below the primitives, and its imports are icons.
const { categories, rules, settings } = rc as unknown as OxlintConfig;

export default defineConfig(withBaseline({ categories, rules, settings, extends: [recommended as OxlintConfig] }, baseline));
