// Public job boards (ATS) linked from a company's own site, and their JSON
// feeds. Pure parsing here; profile.ts does the fetching.
//
// Attribution rule: a page that links three or more DIFFERENT boards is a job
// aggregator, an agency or a portfolio page, so its boards are attributed to
// nobody (we would otherwise credit someone else's hiring to this company).

export type AtsProvider = "greenhouse" | "lever" | "ashby" | "workable";

export interface AtsBoard {
  provider: AtsProvider;
  slug: string;
}

export interface JobPosting {
  title: string;
  url: string | null;
}

const SLUG = "([A-Za-z0-9][A-Za-z0-9_-]{0,79})";
const BOARD_PATTERNS: { provider: AtsProvider; re: RegExp }[] = [
  { provider: "greenhouse", re: new RegExp(`(?:boards|job-boards)(?:\\.eu)?\\.greenhouse\\.io/(?:embed/job_board\\?for=)?${SLUG}`, "gi") },
  { provider: "greenhouse", re: new RegExp(`boards-api\\.greenhouse\\.io/v1/boards/${SLUG}`, "gi") },
  { provider: "greenhouse", re: new RegExp(`greenhouse\\.io/embed/job_board/js\\?for=${SLUG}`, "gi") },
  { provider: "lever", re: new RegExp(`jobs\\.(?:eu\\.)?lever\\.co/${SLUG}`, "gi") },
  { provider: "lever", re: new RegExp(`api\\.lever\\.co/v0/postings/${SLUG}`, "gi") },
  { provider: "ashby", re: new RegExp(`jobs\\.ashbyhq\\.com/${SLUG}`, "gi") },
  { provider: "ashby", re: new RegExp(`api\\.ashbyhq\\.com/posting-api/job-board/${SLUG}`, "gi") },
  { provider: "workable", re: new RegExp(`apply\\.workable\\.com/${SLUG}`, "gi") },
  { provider: "workable", re: new RegExp(`${SLUG}\\.workable\\.com`, "gi") },
];

const NOT_SLUGS = new Set(["embed", "api", "v1", "j", "jobs", "www", "apply", "careers", "static", "assets", "js"]);

/** Distinct boards linked from the HTML. */
export function findAtsBoards(html: string): AtsBoard[] {
  const seen = new Map<string, AtsBoard>();
  for (const { provider, re } of BOARD_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) {
      const slug = m[1].toLowerCase();
      if (NOT_SLUGS.has(slug)) continue;
      seen.set(`${provider}:${slug}`, { provider, slug });
    }
  }
  return [...seen.values()];
}

/** The boards we may attribute to this company: none when 3+ different boards are linked. */
export function attributableBoards(boards: AtsBoard[]): AtsBoard[] {
  return boards.length >= 3 ? [] : boards;
}

export function feedUrl(board: AtsBoard): string {
  const s = encodeURIComponent(board.slug);
  switch (board.provider) {
    case "greenhouse":
      return `https://boards-api.greenhouse.io/v1/boards/${s}/jobs`;
    case "lever":
      return `https://api.lever.co/v0/postings/${s}?mode=json`;
    case "ashby":
      return `https://api.ashbyhq.com/posting-api/job-board/${s}`;
    case "workable":
      return `https://apply.workable.com/api/v1/widget/accounts/${s}`;
  }
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Parse a board's JSON feed into postings. Unknown shapes yield []. */
export function parseFeed(provider: AtsProvider, json: unknown): JobPosting[] {
  const rows: unknown[] =
    provider === "lever"
      ? Array.isArray(json)
        ? json
        : []
      : json && typeof json === "object" && Array.isArray((json as { jobs?: unknown }).jobs)
        ? ((json as { jobs: unknown[] }).jobs)
        : [];
  const out: JobPosting[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const title = provider === "lever" ? str(o.text) : str(o.title);
    if (!title) continue;
    const url = str(o.absolute_url) ?? str(o.hostedUrl) ?? str(o.jobUrl) ?? str(o.url) ?? str(o.shortlink);
    out.push({ title: title.slice(0, 200), url });
  }
  return out;
}

export const DEFAULT_HIRING_TITLES = [
  "sales", "account executive", "sdr", "bdr", "business development", "marketing", "growth",
  "demand generation", "revenue operations", "customer success", "partnerships",
];

/** Whole-word, case-insensitive match of a role title against the hiring titles. */
export function matchHiringTitle(title: string, hiringTitles: string[] = DEFAULT_HIRING_TITLES): string | null {
  const t = title.toLowerCase();
  for (const term of [...hiringTitles].map((x) => x.trim().toLowerCase()).filter(Boolean).sort((a, b) => b.length - a.length)) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[-\s]+/g, "[-\\s]+");
    if (new RegExp(`(^|[^a-z])${esc}($|[^a-z])`, "i").test(t)) return term;
  }
  return null;
}
