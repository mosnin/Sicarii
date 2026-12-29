import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { findSkills, getSkill, SKILLS } from "@/lib/skills";
import { guide, salesGuide } from "@/lib/sales/guide";
import { keyAllows } from "@/lib/mcp/key-profiles";
import manifest from "../public/.well-known/admetos-app.json";
import discovery from "../public/.well-known/agent-skills/index.json";

describe("agent skill delivery", () => {
  it("ships identical application, public discovery and plugin guides", async () => {
    expect(
      execFileSync(process.execPath, ["scripts/sync-agent-skills.mjs", "--check"], { encoding: "utf8" }),
    ).toContain("Verified");
    expect(SKILLS.length).toBeGreaterThanOrEqual(13);
    expect(discovery.skills.map((g) => g.name)).toEqual(SKILLS.map((g) => g.slug));
    for (const item of SKILLS) {
      const source = await readFile("plugins/scalar/skills/" + item.slug + "/SKILL.md", "utf8");
      const file = await readFile("public" + item.url, "utf8");
      expect(source).toEqual(file);
      expect(file).toMatch(/^---\nname: scalar-/);
      expect(await salesGuide({ slug: item.slug })).toEqual({
        slug: item.slug,
        guide: source.slice(source.indexOf("# ")).trimEnd(),
      });
      expect(Buffer.byteLength(file)).toBeLessThanOrEqual(3000);
    }
  });
  it("returns a compact catalog and just one guide by slug", async () => {
    const titles = await salesGuide({});
    expect(titles.guides?.length).toBe(SKILLS.length);
    expect(JSON.stringify(titles)).not.toContain("sales_claim");
    expect(JSON.stringify(titles).length).toBeLessThan(1200);
    expect((await salesGuide({ query: "sales" })).guides?.length).toBeLessThanOrEqual(5);
    expect((await salesGuide({ query: "sales_claim" })).guides?.[0].slug).toBe("scalar-fleet");
    expect((await salesGuide({ query: "nonsense" })).guides).toEqual([]);
  });
  it("supports intent, qualified tool names and group filters", () => {
    expect(findSkills("  Treg  ")[0]?.slug).toBe("scalar-prospect");
    expect(findSkills("scalar_sales_plan")[0]?.slug).toBe("scalar-fleet");
    expect(findSkills("sales_set_fields")[0]?.slug).toBe("scalar-records");
    expect(findSkills("sales_propose_research_plan")[0]?.slug).toBe("scalar-schedules");
    expect(findSkills("sales_queue_workbook")[0]?.slug).toBe("scalar-workbooks");
    expect(findSkills("sales_campaign_outcomes").some((s) => s.slug === "scalar-outcomes")).toBe(true);
    expect(findSkills("sales_review_copy")[0]?.slug).toBe("scalar-outbox");
    expect(findSkills("sales_outbox")[0]?.slug).toBe("scalar-outbox");
    expect(findSkills("wilson")[0]?.slug).toBe("scalar-workbooks");
    expect(findSkills("wallet", "Access")[0]?.slug).toBe("scalar-controls");
    expect(findSkills("sales_operations")[0]?.slug).toBe("scalar-controls");
    expect(findSkills("review", "Invalid")).toEqual([]);
    expect(findSkills("").length).toBe(SKILLS.length);
    expect(getSkill("scalar-mailboxes")?.tools).toContain("sales_request_mailbox");
  });
  it("prefers the dedicated guide without dropping related workflows", async () => {
    const all = new Set(SKILLS.flatMap((s) => s.tools));
    for (const tool of all) {
      const refs = SKILLS.filter((s) => s.tools.includes(tool));
      const owners = refs.filter((s) => s.primary.includes(tool));
      if (refs.length > 1) expect(owners, tool).toHaveLength(1);
      const owner = owners[0] ?? refs[0];
      for (const query of [tool, "  SCALAR_" + tool.toUpperCase() + " "]) {
        const hits = findSkills(query);
        expect(hits[0]?.slug, query).toBe(owner.slug);
        expect(hits).toEqual(expect.arrayContaining(refs));
      }
    }
    expect(findSkills("scalar_sales_outbox", "Access")[0]?.slug).toBe("scalar-controls");
    expect((await salesGuide({ query: "sales_outbox" })).guides?.[0]?.slug).toBe("scalar-outbox");
  });
  it("never treats a user string as a file path", async () => {
    for (const slug of [
      "scalar-../../file",
      "../../SKILL.md",
      "scalar-fleet/",
      "scalar-a.md",
      "",
      "scalar-X",
      "constructor",
    ]) {
      expect(guide.safeParse({ slug }).success).toBe(false);
      await expect(salesGuide({ slug: slug || "scalar-unknown" })).rejects.toMatchObject({ status: 404 });
    }
    expect(guide.safeParse({ query: "x".repeat(121) }).success).toBe(false);
    await expect(salesGuide({ slug: "scalar-fleet", query: "Treg" })).rejects.toThrow(/Choose/);
  });
  it("leaves the worker and coordinator toolsets restricted", () => {
    const entry = manifest.mcp.tools.find((t) => t.name === "sales_guide");
    expect(entry?.effect).toBe("read");
    expect(keyAllows("observer", "sales_guide", true)).toBe(true);
    expect(keyAllows("worker", "sales_guide", true)).toBe(false);
    expect(keyAllows("coordinator", "sales_guide", true)).toBe(false);
  });
});
