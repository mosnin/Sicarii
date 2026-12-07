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
const BINARY = ["**/*.{png,jpg,jpeg,gif,webp,ico,woff,woff2,ttf,otf,mp3,mp4,webm,pdf,zip,gz}", "pnpm-lock.yaml"];

const config = {
  rules: [
    {
      id: "no-em-or-en-dash",
      doc: 'AGENTS.md, Copy: "The application must NEVER use em dashes (the long dash) or en dashes anywhere: not in UI copy, code, comments, docs, commit messages, or model-generated text." CLAUDE.md repeats it as a hard rule.',
      files: ["**/*"],
      exclude: [...BINARY, ...GENERATED],
      inComments: true,
      pattern: /[\u2013\u2014]/,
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
  ],
};

export default config;
