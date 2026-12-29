import { NextRequest } from "next/server";
import { humanRoute, parseBody } from "@/lib/outreach/writing-routes";
import { customPlaybookInput, listPlaybooks, saveCustomPlaybook } from "@/lib/outreach/playbooks";

// GET /api/outreach/playbooks - the user's own playbooks first, then the built-in library (no bodies).
export async function GET() {
  return humanRoute("GET /api/outreach/playbooks", "playbooks-read", 120, async (userId) => ({
    playbooks: await listPlaybooks(userId),
  }));
}

// POST /api/outreach/playbooks - add or replace a custom playbook { id?, title, summary?, body, useFor? }.
export async function POST(req: NextRequest) {
  return humanRoute("POST /api/outreach/playbooks", "playbooks-write", 30, async (userId) => ({
    playbook: await saveCustomPlaybook(userId, await parseBody(req, customPlaybookInput)),
  }));
}
