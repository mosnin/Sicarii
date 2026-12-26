import { z } from "zod";
import { humanRoute, body, query, intParam } from "@/lib/channels/route";
import { PLATFORM_LIMITS, PLATFORMS, SOCIAL_PLAYBOOKS, createSocialDraft, listSocialDrafts } from "@/lib/channels/social";

// GET /api/social-drafts?status=&platform=&limit= - drafts plus the playbooks and limits.
export async function GET(req: Request) {
  const q = query(req);
  return humanRoute("GET /api/social-drafts", { bucket: "social-read", limit: 120 }, async (user) => ({
    drafts: await listSocialDrafts(user.id, { status: q.get("status") || undefined, platform: q.get("platform") || undefined, limit: intParam(q.get("limit")) }),
    playbooks: SOCIAL_PLAYBOOKS,
    limits: PLATFORM_LIMITS,
  }));
}

// POST /api/social-drafts - { platform, body, playbook? }.
export async function POST(req: Request) {
  return humanRoute("POST /api/social-drafts", { bucket: "social-write", limit: 30 }, async (user) => ({
    draft: await createSocialDraft(
      user.id,
      await body(req, z.object({ platform: z.enum(PLATFORMS as [string, ...string[]]), body: z.string().min(1).max(70000), playbook: z.string().max(64).optional() })),
    ),
  }));
}
