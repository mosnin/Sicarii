// Architecture rules for `pnpm lint:arch` (scripts/lint-arch.mjs). Each rule
// encodes one mechanical sentence from CLAUDE.md, AGENTS.md or docs/, quoted
// in `doc`. The design system is `pnpm lint:ds`; the generated Supabase SQL
// and the enrichment accuracy rule have their own tests.
//
// Rule shapes: `imports` (forbidden module specifiers), `pattern` (regex;
// `inComments` searches comments too), `path` (a file matching `files` must
// not exist), `check` (custom). `files` / `exclude` are globs from the root.

const CODE = ["src/**/*.{ts,tsx}", "scripts/**/*.{ts,mjs,js}", "tests/**/*.{ts,tsx}", "prisma/**/*.ts", "*.{ts,mts,mjs}"];
const GENERATED = ["src/generated/**"];
// POLICY (Jiggicons): every icon is a Jiggicon. These are the other icon sets.
const OTHER_ICON_SETS = /^(lucide-react|lucide-react-native|lucide|@tabler\/icons-react|@tabler\/icons|@phosphor-icons\/[^/]+|react-icons|@heroicons\/[^/]+|@hugeicons\/[^/]+|@hugeicons-pro\/[^/]+|@radix-ui\/react-icons|@expo\/vector-icons|@keyline-icons\/[^/]+|@remixicon\/[^/]+)(\/.*)?$/;
// Sparkle and lightning icons, in any spelling an icon id or component name takes.
const BANNED_ICON = /sparkle|magic|wand|lightning|zap|flash|thunder|bolt|star-?burst/i;
const ICON_MODULE = /^(jiggicons|jiggicons-react)(\/.*)?$|(^|\/)components\/jiggicons(\/.*)?$/;
const BINARY = ["**/*.{png,jpg,jpeg,gif,webp,ico,woff,woff2,ttf,otf,mp3,mp4,webm,pdf,zip,gz}", "pnpm-lock.yaml"];

/**
 * The text with every block `next dev` generates blanked out (same length, same lines): from a
 * `<!-- BEGIN:nextjs-<name> -->` marker to its `<!-- END:nextjs-<name> -->`. An unclosed block is kept.
 */
export function withoutNextjsBlocks(text) {
  return text.replace(/<!-- BEGIN:(nextjs-[\w-]+) -->[\s\S]*?<!-- END:\1 -->/g, (block) => block.replace(/[^\n]/g, " "));
}

const config = {
  rules: [
    {
      id: "no-dots",
      doc: 'DESIGN.md and CLAUDE.md: "No dots or pulsing dots. The only acceptable dot shows whether a human is online (and when they were last online). Use a word, a count, or nothing."',
      files: ["src/**/*.{tsx,css}"],
      // Human presence is the one allowed dot, and never for an agent.
      exclude: ["**/*.test.tsx", "src/components/ui/avatar.tsx", "src/components/ui/badge.tsx", "src/components/ui/switch.tsx", "src/components/ui/slider.tsx", "src/components/ui/radio-group.tsx"],
      pattern: /(?![^"`\n]*(?:transition-transform|translate-x))(?<![\w-])(?:size-(?:0\.5|0\.75|1|1\.5|2|2\.5|3)|h-(?:1|1\.5|2|2\.5|3) w-(?:1|1\.5|2|2\.5|3))(?![\w./-])[^"`\n]*\brounded-full\b|\brounded-full\b[^"`\n]*(?<![\w-])size-(?:0\.5|0\.75|1|1\.5|2|2\.5|3)(?![\w./-])|animate-ping|\b(?:StatusDot|UnreadDot|PresenceDot|LiveDot|PriorityDot)\b/,
      message: "dots are for human presence only; use a word, a count, or nothing",
    },
    {
      id: "no-em-or-en-dash",
      doc: 'AGENTS.md, Copy: "The application must NEVER use em dashes (the long dash) or en dashes anywhere: not in UI copy, code, comments, docs, commit messages, or model-generated text." CLAUDE.md repeats it as a hard rule.',
      files: ["**/*"],
      exclude: [...BINARY, ...GENERATED],
      // `next dev` writes its agent blocks into AGENTS.md and re-adds them when removed, so that vendor
      // text is skipped rather than edited (withoutNextjsBlocks).
      check: (file, { source, lineOf }) =>
        [...withoutNextjsBlocks(source(file)).matchAll(/[\u2013\u2014]/g)].map((m) => ({ line: lineOf(source(file), m.index) })),
      message: "use a comma, period, colon, parentheses or a plain hyphen (-) instead of an em or en dash",
    },
    {
      id: "prisma-client-from-generated",
      doc: 'CLAUDE.md, Project specifics: "The client is generated into `src/generated/prisma` (import from `@/generated/prisma/client`, never `@prisma/client`)."',
      files: CODE,
      exclude: GENERATED,
      imports: [/^@prisma\/client(\/.*)?$/],
      message: 'import Prisma from "@/generated/prisma/client"',
    },
    {
      id: "one-prisma-client",
      doc: 'CLAUDE.md, Project specifics: "The client ... connects through the pg adapter in `src/lib/prisma.ts`."',
      files: CODE,
      exclude: [...GENERATED, "src/lib/prisma.ts"],
      pattern: /\bnew\s+PrismaClient\s*\(/,
      message: "use the shared client from src/lib/prisma.ts",
    },
    {
      id: "no-second-orm",
      doc: 'CLAUDE.md, Project specifics: "`prisma/schema.prisma` is the one source of truth ... The Drizzle + Neon layer is gone."',
      files: CODE,
      exclude: GENERATED,
      imports: [/^(drizzle-orm|drizzle-kit|@neondatabase\/serverless)(\/.*)?$/],
      message: "Prisma is the one ORM",
    },
    {
      id: "proxy-not-middleware",
      doc: 'CLAUDE.md and AGENTS.md: "middleware is `src/proxy.ts` (not `middleware.ts`)."',
      files: ["src/middleware.{ts,js}", "middleware.{ts,js}"],
      path: true,
      message: "Next 16 middleware lives in src/proxy.ts",
    },
    {
      id: "identity-through-getauthcontext",
      doc: 'docs/admetos.md: "`getAuthContext` (`src/lib/auth-utils.ts`), the one place every page, route and the OAuth consent screen ask \'who is this\'". CLAUDE.md: "one resolver, `getAuthContext`".',
      files: CODE,
      // The resolver, the proxy's session gate, and the Admetos store's
      // email-verified lookup (a Clerk Backend API read, not a session read).
      exclude: ["src/lib/auth-utils.ts", "src/proxy.ts", "src/lib/admetos/server.ts", ...GENERATED],
      imports: [/^@clerk\/nextjs\/server$/, /^@clerk\/backend(\/.*)?$/],
      message: "ask getAuthContext / getAuthenticatedUser in src/lib/auth-utils.ts who the caller is",
    },
    {
      id: "icons-are-jiggicons",
      doc: 'CLAUDE.md, Project specifics: "Icons are Jiggicons (`@/components/jiggicons`, built from jiggicons.icons.json by scripts/sync-jiggicons.mjs); no other icon set." Vendor and brand marks are drawn by `BrandLogo`.',
      files: CODE,
      exclude: GENERATED,
      imports: [OTHER_ICON_SETS],
      message: 'import the icon from "@/components/jiggicons" (add its id to jiggicons.icons.json); brand marks go through BrandLogo',
    },
    {
      id: "no-sparkle-or-lightning-icons",
      doc: 'CLAUDE.md, Project specifics: "No sparkle, magic or lightning icons, in any icon set or as emoji. AI and agent concepts use `agents` or `bot`."',
      files: [...CODE, "jiggicons.icons.json"],
      exclude: GENERATED,
      check(file, { ts, ast, source, lineOf }) {
        const hits = [];
        if (file.endsWith(".json")) {
          let ids = [];
          try {
            ids = JSON.parse(source(file)).icons ?? [];
          } catch {
            return [{ line: 1, message: "jiggicons.icons.json is not valid JSON" }];
          }
          for (const id of ids) if (BANNED_ICON.test(id)) hits.push({ line: lineOf(source(file), source(file).indexOf(`"${id}"`)), message: `"${id}" is a sparkle or lightning icon` });
          return hits;
        }
        const sf = ast(file);
        for (const stmt of sf.statements) {
          if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue;
          const spec = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : null;
          if (!spec || !(ICON_MODULE.test(spec) || OTHER_ICON_SETS.test(spec))) continue;
          const names = [spec];
          const clause = ts.isImportDeclaration(stmt) ? stmt.importClause : null;
          if (clause?.name) names.push(clause.name.text);
          const bindings = clause?.namedBindings ?? (ts.isExportDeclaration(stmt) ? stmt.exportClause : null);
          if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
            for (const el of bindings.elements) names.push((el.propertyName ?? el.name).text);
          }
          for (const name of names) {
            if (BANNED_ICON.test(name)) hits.push({ line: lineOf(sf.text, stmt.getStart(sf)), message: `${name} is a sparkle or lightning icon: use bot or agents for AI, or no icon` });
          }
        }
        return hits;
      },
      message: "no sparkle or lightning icons",
    },
    {
      id: "no-sparkle-or-lightning-emoji",
      doc: 'CLAUDE.md, Project specifics: "No sparkle, magic or lightning icons, in any icon set or as emoji."',
      files: ["src/**/*.{ts,tsx,js,jsx,mjs,css,json,md,mdx}"],
      exclude: GENERATED,
      pattern: /[\u2728\u26A1\u{1FA84}\u{1F31F}\u{1F4AB}]/u,
      message: "no sparkle, lightning, wand or star emoji in the product",
    },
  ],
};

export default config;
