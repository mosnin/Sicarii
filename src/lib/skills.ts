import index from "../../public/.well-known/agent-skills/index.json";
import metadata from "./skill-index.json";

// Only ship the catalog with the workspace. Fetch the selected guide on demand.
export const SKILLS = metadata.map((item) => {
  const entry = index.skills.find((s) => s.name === item.slug);
  if (!entry) throw new Error("Missing skill manifest entry.");
  return {
    ...item,
    description: entry.description,
    digest: entry.digest,
    url: `/.well-known/agent-skills/${item.slug}/SKILL.md`,
  };
});
export type Skill = (typeof SKILLS)[number];

export function getSkill(slug: string): Skill | undefined {
  return SKILLS.find((s) => s.slug === slug);
}

const words = (value: string) => value.toLowerCase().replace(/[_-]/g, " ");
export function findSkills(query: string, group?: string) {
  const needle = query
    .trim()
    .toLowerCase()
    .replace(/^scalar_(?=[a-z]+_)/, "");
  const parts = words(needle).split(/\s+/).filter(Boolean);
  const results: { item: Skill; score: number }[] = [];
  for (const item of SKILLS) {
    if (group && item.group !== group) continue;
    if (!parts.length) {
      results.push({ item, score: 0 });
      continue;
    }
    const exact = item.slug === needle || item.tools.includes(needle);
    const title = words(item.name + " " + item.slug);
    const body = words([item.description, item.group, item.terms, ...item.tools].join(" "));
    if (!exact && !parts.every((p) => title.includes(p) || body.includes(p))) continue;
    // A cross-reference should never displace a tool's own guide.
    const exactScore = item.slug === needle || item.primary.includes(needle) ? 1001 : 1000;
    results.push({
      item,
      score: exact ? exactScore : parts.reduce((n, p) => n + Number(title.includes(p)), 0),
    });
  }
  return results.sort((a, b) => b.score - a.score).map(({ item }) => item);
}
