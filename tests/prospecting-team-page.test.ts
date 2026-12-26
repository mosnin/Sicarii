// Team-page extraction on fixture HTML: cards, phrases and JSON-LD are read;
// headings, testimonials, former owners and other orgs' officers are not.
import { describe, it, expect } from "vitest";
import { extractPeople, findTeamLinks, isPlausibleName, matchIcpTitle, pickDecisionMakers } from "@/lib/prospecting/team-page";

const HOME = `
<html><body>
<nav>
  <a href="/">Home</a>
  <a href="/about-us">About</a>
  <a href="https://www.acme.com/our-team/">Our Team</a>
  <a href="/services">Services</a>
  <a href="https://other.com/team">Partner team</a>
  <a href="/files/team.pdf">Team PDF</a>
  <a href="/leadership#top">Leadership</a>
</nav>
<p>Family owned and operated by <strong>Maria Gonzalez</strong> and Luis Gonzalez since 2009.</p>
</body></html>`;

const TEAM = `
<html><head>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"LocalBusiness","name":"Acme Plumbing","url":"https://acme.com",
 "founder":{"@type":"Person","name":"Maria Gonzalez"},
 "employee":[{"@type":"Person","name":"Tom Becker","jobTitle":"Office Manager"}]}
</script>
<script type="application/ld+json">
{"@type":"Organization","name":"Big Bank","url":"https://bigbank.com","founder":{"@type":"Person","name":"Richard Moneybags"}}
</script>
</head><body>
<h2>Meet The Team</h2>
<div class="card"><h3>Maria Gonzalez</h3><p>Owner &amp; Master Plumber</p></div>
<div class="card"><h3>Dev Patel</h3><p>Lead Technician</p></div>
<div class="card"><h3>Karen White</h3><p>Former Owner</p></div>
<div class="card"><h3>Paul Green</h3><p>Board Member at Big Bank</p></div>
<section class="testimonials">
  <blockquote>They fixed our leak in an hour!</blockquote>
  <p>Jane Smith</p><p>Homeowner</p>
  <div class="testimonial-item"><h4>Rob Stone</h4><p>Project Manager</p></div>
</section>
<p>- Linda Hart, customer</p>
<p>Originally founded by George Gonzalez, who has since retired.</p>
</body></html>`;

describe("findTeamLinks", () => {
  it("keeps same-domain team/about pages, drops other domains and files", () => {
    const links = findTeamLinks(HOME, "https://acme.com/", "acme.com");
    expect(links).toContain("https://acme.com/about-us");
    expect(links).toContain("https://www.acme.com/our-team/");
    expect(links).toContain("https://acme.com/leadership");
    expect(links.some((l) => l.includes("other.com"))).toBe(false);
    expect(links.some((l) => l.endsWith(".pdf"))).toBe(false);
    expect(links.length).toBeLessThanOrEqual(6);
  });
});

describe("extractPeople", () => {
  it("reads 'owned and operated by' phrases", () => {
    const people = extractPeople(HOME, { domain: "acme.com", companyName: "Acme Plumbing" });
    expect(people.map((p) => p.name).sort()).toEqual(["Luis Gonzalez", "Maria Gonzalez"]);
    expect(people.every((p) => p.title === "Owner")).toBe(true);
  });

  it("reads cards and JSON-LD, rejecting testimonials, former owners, headings and other orgs", () => {
    const people = extractPeople(TEAM, { domain: "acme.com", companyName: "Acme Plumbing" });
    const names = people.map((p) => p.name).sort();
    expect(names).toEqual(["Dev Patel", "Maria Gonzalez", "Tom Becker"]);
    const maria = people.find((p) => p.name === "Maria Gonzalez")!;
    expect(maria.title).toMatch(/Founder|Owner/);
    for (const rejected of ["Karen White", "Paul Green", "Jane Smith", "Rob Stone", "Linda Hart", "George Gonzalez", "Richard Moneybags", "Meet The Team"]) {
      expect(names).not.toContain(rejected);
    }
  });
});

describe("isPlausibleName", () => {
  it("rejects headings and accepts names", () => {
    expect(isPlausibleName("Our Team")).toBe(false);
    expect(isPlausibleName("Meet The Team")).toBe(false);
    expect(isPlausibleName("Leadership")).toBe(false);
    expect(isPlausibleName("Mary-Kate O'Neil")).toBe(true);
  });
});

describe("matchIcpTitle", () => {
  it("matches whole words and owner synonyms", () => {
    expect(matchIcpTitle("Co-Founder & CTO", ["owner"])).toBe("co-founder");
    expect(matchIcpTitle("Managing Director", ["owner"])).toBe("managing director");
    expect(matchIcpTitle("Proprietor", ["founder"])).toBe("proprietor");
    expect(matchIcpTitle("Directory Assistant", ["director"])).toBeNull();
    expect(matchIcpTitle("Executive Assistant to the CEO")).toBeNull();
    expect(matchIcpTitle("Former Owner")).toBeNull();
    expect(matchIcpTitle("Lead Technician", ["owner"])).toBeNull();
  });
});

describe("pickDecisionMakers", () => {
  it("returns at most two, owners first", () => {
    const picks = pickDecisionMakers([
      { name: "A One", title: "Director", source: "card", evidence: "" },
      { name: "B Two", title: "Owner", source: "card", evidence: "" },
      { name: "C Three", title: "President", source: "card", evidence: "" },
      { name: "D Four", title: "Technician", source: "card", evidence: "" },
    ]);
    expect(picks.map((p) => p.name)).toEqual(["B Two", "C Three"]);
  });
});
