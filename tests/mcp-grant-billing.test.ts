// Paid research, credits and plans spend a team workspace's money, and only an
// admin may do that. A member can approve an OAuth grant (/oauth/*) on a team
// workspace, and that token reaches /api/mcp directly, never through the
// Admetos gateway, so the MCP route itself refuses the billing tools to a
// grant a member approved. A grant an admin approved, and a personal grant,
// still spend.
import { beforeEach, describe, expect, it, vi } from "vitest";

// Nothing in the database: the credential is the mocked grant below.
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get: () =>
        new Proxy(
          {},
          { get: () => async () => null },
        ),
    },
  ),
}));

const grant = vi.hoisted(() => ({
  current: null as null | { userId: string; accountId: string; workspaceRole: string | null },
}));

vi.mock("@/lib/oauth-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/oauth-server")>();
  return {
    ...actual,
    authenticateOauthAccessToken: async (token?: string | null) =>
      token === "sco_at_test" && grant.current
        ? {
            tokenId: "tok_1",
            grantId: "grant_1",
            userId: grant.current.userId,
            accountId: grant.current.accountId,
            workspaceRole: grant.current.workspaceRole,
            scopes: ["mcp"],
            resource: null,
            clientId: "client_1",
            clientName: "Test client",
          }
        : null,
  };
});

const research = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("@/lib/research-operations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/research-operations")>();
  return {
    ...actual,
    researchWeb: async (userId: string) => {
      research.calls.push(userId);
      return { results: [] };
    },
  };
});

let ip = 10;

async function callResearchWeb(): Promise<{ isError?: boolean; text: string }> {
  const { POST } = await import("@/app/api/mcp/[transport]/route");
  const res = await POST(
    new Request("https://tryscalar.xyz/api/mcp/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer sco_at_test",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-forwarded-for": `192.0.2.${ip++}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "research_web", arguments: { objective: "Who makes forklifts in Ohio", queries: ["forklift makers Ohio"] } },
      }),
    }),
  );
  expect(res.status).toBe(200);
  const raw = await res.text();
  const json = raw.trim().startsWith("{") ? raw : (raw.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
  const body = JSON.parse(json) as { result: { isError?: boolean; content: { text: string }[] } };
  return { isError: body.result.isError, text: body.result.content[0]?.text ?? "" };
}

beforeEach(() => {
  research.calls = [];
});

describe("billing tools on an OAuth grant", () => {
  it("are refused to a grant a member approved on a team workspace", async () => {
    grant.current = { userId: "user_member", accountId: "ws_team", workspaceRole: "member" };
    const out = await callResearchWeb();
    expect(out.isError).toBe(true);
    expect(out.text).toContain("Only a workspace admin");
    expect(research.calls).toEqual([]);
  });

  it("are refused when the approver's role is unknown", async () => {
    grant.current = { userId: "user_member", accountId: "ws_team", workspaceRole: "guest" };
    const out = await callResearchWeb();
    expect(out.isError).toBe(true);
    expect(research.calls).toEqual([]);
  });

  it("run for a grant an admin or owner approved", async () => {
    for (const role of ["admin", "owner"]) {
      grant.current = { userId: `user_${role}`, accountId: "ws_team", workspaceRole: role };
      const out = await callResearchWeb();
      expect(out.isError).toBeFalsy();
    }
    expect(research.calls).toEqual(["ws_team", "ws_team"]);
  });

  it("run for a personal grant", async () => {
    grant.current = { userId: "user_solo", accountId: "user_solo", workspaceRole: null };
    const out = await callResearchWeb();
    expect(out.isError).toBeFalsy();
    expect(research.calls).toEqual(["user_solo"]);
  });
});
