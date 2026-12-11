// Website signal detectors on fixture HTML, robots.txt and sitemap.xml, the
// bot-challenge check, and the ATS attribution rule.
import { describe, it, expect } from "vitest";
import {
  blockedAiCrawlers,
  blogStaleMonths,
  dateNear,
  detectAccelerator,
  detectBooking,
  detectContactForm,
  detectFunding,
  detectGoogleAds,
  detectIncumbentAgency,
  detectMetaAds,
  detectYc,
  hasSchemaMarkup,
  homepageObservations,
  parseSitemap,
  sitemapUrlsFromRobots,
  SIGNAL_CATALOG,
} from "@/lib/prospecting/signals";
import { attributableBoards, feedUrl, findAtsBoards, matchHiringTitle, parseFeed } from "@/lib/prospecting/ats";
import { looksChallenged } from "@/lib/prospecting/fetch";

const NOW = new Date(Date.UTC(2026, 11, 9));

const HOMEPAGE = `
<html><head>
<script async src="https://www.googletagmanager.com/gtag/js?id=AW-123456789"></script>
<script>!function(f,b,e,v,n,t,s){}(window, document,'script','https://connect.facebook.net/en_US/fbevents.js'); fbq('init', '1234567890');</script>
<script src="https://cdn.shopify.com/s/files/x.js"></script>
</head><body>
<a href="/contact-us">Contact</a>
<p>Proudly backed by Y Combinator (YC W24).</p>
<footer><p>&copy; 2026 Acme. Website by Pixel Forge Studio</p></footer>
</body></html>`;

describe("homepage detectors", () => {
  it("finds ads pixels", () => {
    expect(detectGoogleAds(HOMEPAGE)?.text).toBe("AW-123456789");
    expect(detectMetaAds(HOMEPAGE)?.text).toBe("1234567890");
    expect(detectGoogleAds("<p>plain</p>")).toBeNull();
  });

  it("schema markup and booking", () => {
    expect(hasSchemaMarkup(HOMEPAGE)).toBe(false);
    expect(hasSchemaMarkup('<script type="application/ld+json">{"@type":"Organization"}</script>')).toBe(true);
    expect(hasSchemaMarkup('<div itemscope itemtype="https://schema.org/LocalBusiness">')).toBe(true);
    expect(detectBooking(HOMEPAGE)).toBeNull();
    expect(detectBooking('<iframe src="https://calendly.com/acme/30min">')).toBe("Calendly");
  });

  it("credits a footer agency but not a site builder or 'made with love'", () => {
    const a = detectIncumbentAgency(HOMEPAGE);
    expect(a?.text).toBe("Pixel Forge Studio");
    expect(a?.num).toBeGreaterThan(0.8);
    expect(detectIncumbentAgency("<footer>Powered by Squarespace</footer>")).toBeNull();
    expect(detectIncumbentAgency("<footer>Made with love in Ohio</footer>")).toBeNull();
    expect(detectIncumbentAgency("<footer>Powered by Brightline Digital</footer>")?.num).toBeLessThan(0.5);
  });

  it("contact form URL", () => {
    expect(detectContactForm(HOMEPAGE, "https://acme.com/", "acme.com")?.text).toBe("https://acme.com/contact-us");
    const form = '<form><input type="email" name="email"><textarea name="message"></textarea></form>';
    expect(detectContactForm(form, "https://acme.com/", "acme.com")?.text).toBe("https://acme.com/");
  });

  it("YC and accelerators from the company's own text", () => {
    expect(detectYc("Proudly backed by Y Combinator")).not.toBeNull();
    expect(detectYc("We read Y Combinator essays")).toBeNull();
    expect(detectAccelerator("A Techstars Boston company")?.text).toBe("Techstars");
  });

  it("funding needs a date within 18 months", () => {
    const recent = detectFunding("March 2026 - We raised $12M in our Series A led by Example Ventures.", NOW);
    expect(recent?.num).toBe(12_000_000);
    expect(recent?.text).toMatch(/Series A, 2026-03/);
    expect(detectFunding("January 2023: we raised $5M in a seed round.", NOW)).toBeNull();
    expect(detectFunding("We raised $5M in a seed round.", NOW)).toBeNull(); // no date: never assume recent
  });

  it("dateNear picks the newest date", () => {
    expect(dateNear("Posted 2025-01-02, updated Oct 3, 2026")?.toISOString().slice(0, 7)).toBe("2026-10");
  });

  it("homepageObservations bundles the codes", () => {
    const codes = homepageObservations({ html: HOMEPAGE, headers: {}, url: "https://acme.com/", domain: "acme.com", now: NOW }).map((o) => o.code);
    expect(codes).toEqual(expect.arrayContaining(["RUNNING_GOOGLE_ADS", "RUNNING_META_ADS", "TECH_STACK", "NO_SCHEMA_MARKUP", "NO_ONLINE_BOOKING", "INCUMBENT_AGENCY", "CONTACT_FORM_URL", "YC_BACKED"]));
    for (const c of codes) expect(SIGNAL_CATALOG.some((s) => s.code === c)).toBe(true);
  });
});

describe("robots.txt", () => {
  it("lists AI crawlers shut out of the whole site", () => {
    const robots = `
User-agent: GPTBot
Disallow: /

User-agent: CCBot
User-agent: ClaudeBot
Disallow: /

User-agent: Google-Extended
Disallow: /private

User-agent: *
Allow: /
Sitemap: https://acme.com/sitemap_index.xml
`;
    expect(blockedAiCrawlers(robots).sort()).toEqual(["CCBot", "ClaudeBot", "GPTBot"]);
    expect(sitemapUrlsFromRobots(robots)).toEqual(["https://acme.com/sitemap_index.xml"]);
  });

  it("a global Disallow: / blocks bots without their own group", () => {
    expect(blockedAiCrawlers("User-agent: *\nDisallow: /\n")).toEqual(["GPTBot", "ClaudeBot", "CCBot", "Google-Extended"]);
    expect(blockedAiCrawlers("User-agent: *\nDisallow:\n")).toEqual([]);
  });
});

describe("sitemap.xml", () => {
  const xml = `<?xml version="1.0"?><urlset>
    <url><loc>https://acme.com/</loc><lastmod>2026-11-01</lastmod></url>
    <url><loc>https://acme.com/blog/first-post</loc><lastmod>2024-05-01</lastmod></url>
    <url><loc>https://acme.com/blog/second-post</loc><lastmod>2025-02-10T10:00:00+00:00</lastmod></url>
    <url><loc><![CDATA[https://acme.com/services]]></loc></url>
  </urlset>`;

  it("parses entries and flags a stale blog", () => {
    const { entries, children } = parseSitemap(xml);
    expect(entries).toHaveLength(4);
    expect(children).toEqual([]);
    const stale = blogStaleMonths(entries, NOW);
    expect(stale?.months).toBeGreaterThanOrEqual(21);
  });

  it("a fresh blog is not stale, and no blog means no signal", () => {
    const fresh = parseSitemap(`<urlset><url><loc>https://a.com/news/x</loc><lastmod>2026-10-01</lastmod></url></urlset>`).entries;
    expect(blogStaleMonths(fresh, NOW)).toBeNull();
    expect(blogStaleMonths(parseSitemap(`<urlset><url><loc>https://a.com/x</loc><lastmod>2020-01-01</lastmod></url></urlset>`).entries, NOW)).toBeNull();
  });

  it("reads a sitemap index", () => {
    const idx = parseSitemap(`<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap><sitemap><loc>https://a.com/s2.xml</loc></sitemap></sitemapindex>`);
    expect(idx.children).toEqual(["https://a.com/s1.xml", "https://a.com/s2.xml"]);
  });
});

describe("bot challenge", () => {
  it("recognizes interstitials as challenged", () => {
    expect(looksChallenged(403, {}, "<html><title>Just a moment...</title></html>")).toBe(true);
    expect(looksChallenged(200, { "cf-mitigated": "challenge" }, "")).toBe(true);
    expect(looksChallenged(200, {}, "<html><title>Acme</title></html>")).toBe(false);
  });
});

describe("ATS boards", () => {
  it("finds boards and builds feed URLs", () => {
    const html = `<a href="https://boards.greenhouse.io/acme">Jobs</a> <a href="https://jobs.lever.co/acme/123">Role</a>`;
    const boards = findAtsBoards(html);
    expect(boards).toEqual([
      { provider: "greenhouse", slug: "acme" },
      { provider: "lever", slug: "acme" },
    ]);
    expect(feedUrl(boards[0])).toBe("https://boards-api.greenhouse.io/v1/boards/acme/jobs");
    expect(feedUrl({ provider: "ashby", slug: "acme" })).toBe("https://api.ashbyhq.com/posting-api/job-board/acme");
  });

  it("a page linking 3+ different boards is attributed to nobody", () => {
    const html = `
      <a href="https://boards.greenhouse.io/alpha">A</a>
      <a href="https://jobs.lever.co/beta">B</a>
      <a href="https://jobs.ashbyhq.com/gamma">C</a>`;
    const boards = findAtsBoards(html);
    expect(boards).toHaveLength(3);
    expect(attributableBoards(boards)).toEqual([]);
    expect(attributableBoards(boards.slice(0, 2))).toHaveLength(2);
  });

  it("parses each provider's feed", () => {
    expect(parseFeed("greenhouse", { jobs: [{ title: "Account Executive", absolute_url: "https://x" }] })).toEqual([{ title: "Account Executive", url: "https://x" }]);
    expect(parseFeed("lever", [{ text: "SDR", hostedUrl: "https://y" }])).toEqual([{ title: "SDR", url: "https://y" }]);
    expect(parseFeed("ashby", { jobs: [{ title: "Growth Lead", jobUrl: "https://z" }] })[0].title).toBe("Growth Lead");
    expect(parseFeed("workable", { jobs: [{ title: "Engineer", url: "https://w" }] })[0].title).toBe("Engineer");
    expect(parseFeed("greenhouse", { nope: true })).toEqual([]);
  });

  it("matches hiring titles as whole words", () => {
    expect(matchHiringTitle("Senior Account Executive, EMEA")).toBe("account executive");
    expect(matchHiringTitle("Salesforce Developer")).toBeNull();
    expect(matchHiringTitle("Head of Sales")).toBe("sales");
  });
});
