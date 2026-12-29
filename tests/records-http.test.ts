import { beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceMarker } from "@/lib/admetos/scope";
import { body, params, crm } from "@/lib/sales/records/http";
import * as books from "@/app/api/crm/workbooks/[action]/route";
import * as metadata from "@/app/api/crm/fields/[id]/route";

const state = vi.hoisted(() => ({
  auth: vi.fn(),
  rate: vi.fn(),
  edit: vi.fn(),
  list: vi.fn(),
  run: vi.fn(),
}));
vi.mock("@/lib/auth-utils", () => ({ getAuthContext: state.auth }));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  checkRateLimit: state.rate,
}));
vi.mock("@/lib/sales/records/fields", () => ({ editField: state.edit, fieldHistory: vi.fn() }));
vi.mock("@/lib/sales/workbook/books", () => ({
  listBooks: state.list,
  bookHistory: vi.fn(),
  runHistory: vi.fn(),
  saveBook: vi.fn(),
  archiveBook: vi.fn(),
}));
vi.mock("@/lib/sales/workbook/evaluate", () => ({ preview: vi.fn(), recordRun: state.run }));
vi.mock("@/lib/sales/workbook/planning", () => ({ planLookups: vi.fn(), queueLookups: vi.fn() }));
const marker = workspaceMarker("team", "alice");
const user = (admin = true) => ({
  account: { id: "team" },
  actor: { id: "alice" },
  workspaceRole: admin ? "admin" : "member",
});
const url = "https://app.example.test/api/crm/";
const get = (headers: Record<string, string>) => new Request(url + "views", { headers });
const json = (value: string, path = "field-values", extra: Record<string, string> = {}) =>
  new Request(url + path, {
    method: "POST",
    headers: { "x-scalar-view": marker, "content-type": "application/json", ...extra },
    body: value,
  });
describe("CRM REST boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.auth.mockResolvedValue(user());
    state.rate.mockResolvedValue({ success: true });
    state.edit.mockResolvedValue({ revision: 2 });
  });
  it("uses the signed principal, scopes the read throttle by member and returns private results", async () => {
    const fn = vi.fn(async () => ({ items: [] }));
    for (const headers of [
      { "x-scalar-view": marker },
      { "x-crm-workspace": "team", "x-crm-actor": "alice" },
    ] as Record<string, string>[]) {
      const response = await crm(get(headers), "views", fn);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.json()).toEqual({ items: [] });
    }
    expect(fn).toHaveBeenCalledWith(
      { userId: "team", actor: "human:alice" },
      { userId: "team", actorId: "alice", admin: true },
    );
    expect(state.rate).toHaveBeenCalledWith("outreach-crm-read:team:alice", 120, 60000);
  });
  it("checks the workbook action, view and authority before dispatch and keeps responses private", async () => {
    const call = (action: string, q = "{}", extra: Record<string, string> = {}) =>
      books.POST(json(q, "workbooks/" + action, extra), { params: Promise.resolve({ action }) });
    for (const action of ["__proto__", "constructor", "unknown"]) {
      const result = await call(action);
      expect(result.status).toBe(404);
      expect(result.headers.get("cache-control")).toContain("no-store");
    }
    expect(state.auth).not.toHaveBeenCalled();
    state.auth.mockResolvedValue(user(false));
    for (const action of ["apply", "queue", "plan"]) expect((await call(action)).status).toBe(403);
    expect((await call("capture", "{}", { "x-scalar-view": workspaceMarker("team", "bob") })).status).toBe(
      403,
    );
    expect(state.run).not.toHaveBeenCalled();
    state.run.mockResolvedValue({ id: "run" });
    state.list.mockResolvedValue({ items: [] });
    const booksPage = await call("list", '{"kind":"company"}');
    expect(booksPage.status).toBe(200);
    expect(booksPage.headers.get("cache-control")).toBe("private, no-store");
    expect(state.rate).toHaveBeenCalledWith("outreach-crm-read:team:alice", 120, 60000);
    expect((await call("capture")).status).toBe(200);
    expect(state.run).toHaveBeenCalledWith({ userId: "team", actor: "human:alice" }, {});
    state.auth.mockResolvedValue(user(true));
    expect((await call("apply")).status).toBe(200);
    expect(state.run).toHaveBeenCalledWith({ userId: "team", actor: "human:alice" }, {}, true);
    expect(state.rate).toHaveBeenCalledWith("outreach-crm-edit:team:alice", 40, 60000);
  });
  it("requires the displayed context and rejects disagreement before calling the handler", async () => {
    const fn = vi.fn();
    for (const [headers, code] of [
      [{}, 428],
      [{ "x-crm-workspace": "team" }, 403],
      [{ "x-crm-actor": "alice", "x-crm-workspace": "other" }, 403],
      [{ "x-scalar-view": workspaceMarker("team", "bob") }, 403],
      [{ "x-scalar-view": marker, "x-crm-actor": "bob", "x-crm-workspace": "team" }, 403],
    ] as [Record<string, string>, number][]) {
      const response = await crm(get(headers), "set", fn);
      expect(response.status).toBe(code);
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
    expect(fn).not.toHaveBeenCalled();
  });
  it("refuses admin actions to members while keeping ordinary, scoped record operations available", async () => {
    state.auth.mockResolvedValue(user(false));
    const fn = vi.fn(async () => ({ ok: true }));
    for (const op of ["create_field", "revise_field", "archive_field", "preview", "import"] as const)
      expect((await crm(get({ "x-scalar-view": marker }), op, fn)).status).toBe(403);
    expect(fn).not.toHaveBeenCalled();
    for (const op of ["views", "fields", "history", "query", "save_view", "set"] as const)
      expect((await crm(get({ "x-scalar-view": marker }), op, fn)).status).toBe(200);
    expect(state.rate).toHaveBeenCalledWith("outreach-crm-edit:team:alice", 40, 60000);
  });
  it("returns the throttle and sign-in response without touching data", async () => {
    const fn = vi.fn();
    state.rate.mockResolvedValue({ success: false, remaining: 0, resetAt: Date.now() + 15000 });
    const r = await crm(get({ "x-scalar-view": marker }), "import", fn);
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBeTruthy();
    expect(state.rate).toHaveBeenCalledWith("outreach-crm-import:team", 15, 60000);
    state.auth.mockRejectedValue(Response.json({ error: "Sign in" }, { status: 401 }));
    expect((await crm(get({ "x-scalar-view": marker }), "fields", fn)).status).toBe(401);
    expect(fn).not.toHaveBeenCalled();
  });
  it("accepts one JSON object and enforces distinct wire limits on bytes read", async () => {
    const big = JSON.stringify({ csv: "x".repeat(262145) });
    await expect(body(json(big))).rejects.toMatchObject({ status: 413 });
    await expect(body(json(big, "field-values?path=/crm/import/apply"))).rejects.toMatchObject({
      status: 413,
    });
    expect(await body(json(big, "import/preview"))).toEqual(JSON.parse(big));
    await expect(
      body(json('{"csv":"' + "a".repeat(1152 * 1024) + '"}', "import/apply")),
    ).rejects.toMatchObject({ status: 413 });
    await expect(body(json("{}", "views", { "content-length": "800000" }))).rejects.toMatchObject({
      status: 413,
    });
    await expect(body(json("{}", "views", { "content-type": "text/plain" }))).rejects.toMatchObject({
      status: 415,
    });
    for (const invalid of ["", "true", "null", "[]", "{", "0"])
      await expect(body(json(invalid))).rejects.toMatchObject({ status: 400 });
    expect(
      await body(json('{"fields":[]}', "views", { "content-type": "Application/JSON; charset=UTF-8" })),
    ).toEqual({ fields: [] });
  });
  it("rejects ambiguous parameters and a conflicting path before dispatching a field update", async () => {
    for (const suffix of ["kind=company&kind=contact", "archived=yes", "ids=oops"])
      expect(() => params(new Request(url + "fields?" + suffix))).toThrow();
    const q = params(new Request(url + "fields?archived=false&take=10&ids=%5B%22id%22%5D"));
    expect(q).toEqual({ archived: false, take: 10, ids: ["id"] });
    const ctx = { params: Promise.resolve({ id: "requested" }) };
    expect((await metadata.PATCH(json('{"fieldId":"another"}'), ctx)).status).toBe(400);
    expect(state.edit).not.toHaveBeenCalled();
    expect((await metadata.PATCH(json('{"archived":false}'), ctx)).status).toBe(200);
    expect(state.edit).toHaveBeenCalledWith(
      { userId: "team", actor: "human:alice" },
      { fieldId: "requested", archived: false },
      "archive",
    );
  });
});
