// Small, dependency-free HTML helpers shared by the prospecting extractors
// (email pattern, team page, website signals). Pure functions only: no
// network, no database, so every extractor can be tested on fixture HTML.

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  commat: "@",
  period: ".",
  hyphen: "-",
  dash: "-",
  ndash: "-",
  mdash: "-",
  lowbar: "_",
  plus: "+",
  colon: ":",
  sol: "/",
  rsquo: "'",
  lsquo: "'",
  ldquo: '"',
  rdquo: '"',
  hellip: "...",
};

/** Decode HTML character references (named, decimal and hex). */
export function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      // Long dashes (U+2013, U+2014) become a plain hyphen (house copy rule).
      return code === 0x2013 || code === 0x2014 ? "-" : String.fromCodePoint(code);
    }
    const named = NAMED_ENTITIES[ref.toLowerCase()];
    return named ?? whole;
  });
}

/** Drop scripts, styles, comments and tags; collapse whitespace. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Lowercase host without a leading www. */
export function bareHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
}

/** A registrable-looking domain from a website, domain or URL string, or null. */
export function toDomain(value?: string | null): string | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = bareHost(u.hostname);
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** True when `host` is the company domain or one of its subdomains. */
export function onDomain(host: string, domain: string): boolean {
  const h = bareHost(host);
  const d = bareHost(domain);
  return h === d || h.endsWith(`.${d}`);
}

export interface Link {
  href: string; // absolute URL
  text: string; // visible anchor text
}

/** Every <a href> on the page, resolved against `baseUrl`. */
export function extractLinks(html: string, baseUrl: string): Link[] {
  const out: Link[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const hrefMatch = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[1]);
    const rawHref = hrefMatch ? (hrefMatch[2] ?? hrefMatch[3] ?? hrefMatch[4] ?? "") : "";
    if (!rawHref) continue;
    let abs: string;
    try {
      abs = new URL(decodeEntities(rawHref.trim()), baseUrl).toString();
    } catch {
      continue;
    }
    out.push({ href: abs, text: htmlToText(m[2]).slice(0, 200) });
  }
  return out;
}

/** The parsed bodies of every JSON-LD block on the page (bad JSON skipped). */
export function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const body = m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, "");
    try {
      out.push(JSON.parse(body));
    } catch {
      // Malformed JSON-LD is common; skip it rather than guess.
    }
  }
  return out;
}

/** Walk any JSON value depth-first, calling `visit` on every object node. */
export function walkJson(value: unknown, visit: (node: Record<string, unknown>) => void, depth = 0): void {
  if (depth > 12 || value == null) return;
  if (Array.isArray(value)) {
    for (const v of value) walkJson(v, visit, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const node = value as Record<string, unknown>;
    visit(node);
    for (const v of Object.values(node)) walkJson(v, visit, depth + 1);
  }
}

/** Fold accents and case so "José" and "jose" compare equal. */
export function foldName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}
