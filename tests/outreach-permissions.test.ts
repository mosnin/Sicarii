import { beforeEach, expect, it, vi } from "vitest";
import { placeContactCall, listDueFollowups } from "@/lib/crm-operations";
import { listStalledDeals } from "@/lib/breakup-operations";
import { outreachBlock } from "@/lib/outreach-permissions";

const mocks = vi.hoisted(() => ({ placeCall: vi.fn(), email: vi.fn(), social: vi.fn(), queue: vi.fn() }));
vi.mock("@/lib/agentphone", () => ({ placeCall: mocks.placeCall }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  user: { findUnique: async () => ({ agentPhoneApiKey: "example" }) },
  contact: { findMany: mocks.queue, findUnique: async () => ({ userId: "owner", id: "one", phone: "+15550100001" }) },
  contactEmail: { findMany: mocks.email }, contactSocialMessage: { findMany: mocks.social },
} }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.email.mockResolvedValue([]);
  mocks.social.mockResolvedValue([]);
});

it.each(["email", "social"] as const)("blocks calls before provider dispatch on %s withdrawal", async channel => {
  mocks[channel].mockResolvedValue([{ body: "Please stop reaching out." }]);
  await expect(placeContactCall("owner", { contactId: "one", systemPrompt: "Call" })).rejects.toMatchObject({ status: 409 });
  expect(mocks.placeCall).not.toHaveBeenCalled();
});

it("requires human review when evidence cannot be checked completely", () => {
  expect(outreachBlock({ emails: [{ body: "x".repeat(8192) + " Stop" }], socialMessages: [] })).toMatch(/review limit/);
  expect(outreachBlock({ socialMessages: Array(201).fill({ body: "ok" }), emails: [] })).toMatch(/review limit/);
});

it("excludes suppressed contacts and private messages from both queues", async () => {
  mocks.queue.mockResolvedValue([
    { id: "one", emails: [{ body: "Thanks" }], socialMessages: [{ body: "Please don't follow up" }] },
    { id: "two", emails: [{ subject: "Stop" }], socialMessages: [] },
    { id: "three", emails: [{ body: "Private" }], socialMessages: [] },
  ]);
  for (const list of [listDueFollowups, listStalledDeals]) {
    expect(await list("owner", {})).toEqual([{ id: "three" }]);
    expect(mocks.queue).toHaveBeenLastCalledWith(expect.objectContaining({ select: expect.objectContaining({
      emails: expect.objectContaining({ where: { direction: "INBOUND" } }),
      socialMessages: expect.objectContaining({ where: { direction: "INBOUND" } }),
    }) }));
  }
});

it.each([
  "Please cease all communication.", "No more calls please.", "Please quit contacting me.",
  "Please do not get in touch again.", "Please stop all outreach.",
  "No further phone calls", "Cease communications with us", "Never get in touch with us again",
])("honors a withdrawal through either inbound channel: %s", body => {
  expect(outreachBlock({ emails: [{ body }], socialMessages: [] })).toBeTruthy();
  expect(outreachBlock({ emails: [], socialMessages: [{ body }] })).toBeTruthy();
});

it.each([
  "Can you demonstrate how to stop all outreach?", "Please send the quote.\n> No more calls please.",
  "Can we get in touch again?", "Please do not stop all outreach.", "No more calls are dropped by this release.",
])("keeps a quoted withdrawal or a product question distinct: %s", body => {
  expect(outreachBlock({ emails: [{ body }], socialMessages: [] })).toBeFalsy();
});
