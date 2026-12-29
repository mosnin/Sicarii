import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { OpError } from "@/lib/op-error";
import { getSkill, findSkills } from "@/lib/skills";

export const guide = z.object({
  query: z.string().trim().min(1).max(120).optional(),
  slug: z
    .string()
    .min(1)
    .max(64)
    .regex(/^scalar-[a-z]+(?:-[a-z]+)*$/)
    .optional(),
});
export const guideDescription =
  "List short workflow titles, search by keywords or tool name, or pass one slug to read a guide. Use only tools available to this caller.";

export async function salesGuide(input: z.infer<typeof guide>) {
  if (!input.slug) {
    const items = findSkills(input.query ?? "");
    return {
      guides: items.slice(0, input.query ? 5 : items.length).map(({ slug, name }) => ({ slug, name })),
    };
  }
  if (input.query) throw new OpError("Choose a slug or a search query.");
  const skill = getSkill(input.slug);
  if (!skill) throw new OpError("Unknown guide. Omit the slug to see available guides.", 404);
  // Never use a caller-provided string as a path. Only indexed files ship.
  const raw = await readFile(join(process.cwd(), "public", skill.url), "utf8").catch(() => null);
  if (!raw || "sha256:" + createHash("sha256").update(raw).digest("hex") !== skill.digest)
    throw new OpError("Guide unavailable. Check the installed Scalar release.", 503);
  return { slug: skill.slug, guide: raw.replace(/^---\n[\s\S]*?\n---\n\n/, "").trimEnd() };
}
