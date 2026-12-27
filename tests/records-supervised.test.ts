import { describe, it, expect, vi } from "vitest";
import { scalarReads } from "../plugins/scalar/conditional-reads.mjs";
import manifest from "../public/.well-known/admetos-app.json";

const workspace = { id: "org_example00", slug: "demo" };
const initializeResult = { _meta: { "com.admetos/workspace": workspace } };
const name = "scalar_sales_records";
const offer = "read:" + "a".repeat(64) + ":" + name;
const field = { type: "object", properties: { view: { type: "object" } } };
const description = () => ({
  _meta: { "com.admetos/read": offer },
  structuredContent: {
    name,
    app: "scalar",
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: field,
  },
});
const returned = { content: [{ type: "text", text: '{"rows":[],"schemaVersion":2}' }] };
type Input = { name: string; arguments: { name: string; arguments?: Record<string, unknown> } };
function host() {
  const review = vi.fn(async () => true);
  const callTool = vi.fn(
    async ({ name }: Input): Promise<unknown> => (name === "admetos_describe" ? description() : returned),
  );
  return { workspace, initializeResult, review, callTool, tools: ["sales_records"] };
}
describe("Supervised workspace reads", () => {
  it("restricts the allowlist to sales reads and requires explicit workspace proof", () => {
    for (const t of manifest.mcp.tools) {
      const run = () => scalarReads({ ...host(), tools: [t.name] });
      if (t.name.startsWith("sales_") && t.effect === "read") expect(run).not.toThrow();
      else expect(run).toThrow(/configuration/);
    }
    for (const opts of [
      { initializeResult: {} },
      { workspace: { ...workspace, id: "other" } },
      { workspace: { ...workspace, slug: "other" } },
      { workspace: null },
    ])
      expect(() => scalarReads({ ...host(), ...opts })).toThrow(/workspace/);
    expect(() => scalarReads({ ...host(), review: undefined })).toThrow(/configuration/);
  });
  it("binds the reviewed argument snapshot and never returns gateway metadata", async () => {
    const opts = host();
    const review = vi.fn(async (q: { arguments: { view: { id: string } } }) => {
      expect(q.arguments.view.id).toBe("original");
      q.arguments.view.id = "mutated";
      return true;
    });
    const reader = scalarReads({ ...opts, review });
    const args = { view: { id: "original" } };
    const result = reader.read("sales_records", args);
    args.view.id = "changed";
    expect(await result).toEqual({ trusted: false, value: { rows: [], schemaVersion: 2 } });
    expect(review).toHaveBeenCalledTimes(1);
    expect(opts.callTool.mock.calls[1][0]).toEqual({
      name: "admetos_call",
      arguments: { name: offer, arguments: { view: { id: "original" } } },
    });
    await expect(reader.read("sales_sources", {})).rejects.toMatchObject({ code: "scope" });
    expect(opts.callTool).toHaveBeenCalledTimes(2);
  });
  it("shares one description per connection and invokes the local and gateway check every time", async () => {
    const opts = host();
    const r = scalarReads(opts);
    await Promise.all(Array.from({ length: 40 }, (_, i) => r.read("sales_records", { take: i + 1 })));
    expect(opts.callTool).toHaveBeenCalledTimes(41);
    expect(opts.review).toHaveBeenCalledTimes(40);
    expect(opts.callTool.mock.calls.filter(([c]) => c.name === "admetos_describe")).toHaveLength(1);
    expect(opts.callTool.mock.calls.slice(1).every(([c]) => c.arguments.name === offer)).toBe(true);
    r.close();
    await expect(r.read("sales_records")).rejects.toMatchObject({ code: "closed" });
    expect(opts.callTool).toHaveBeenCalledTimes(41);
  });
  it("refuses missing conditions, mismatched tools, ambiguous permission and absent schemas", async () => {
    const d = description();
    const shape = d.structuredContent;
    for (const result of [
      { ...d, _meta: {} },
      { ...d, _meta: { "com.admetos/read": "scalar_sales_records" } },
      { ...d, _meta: { "com.admetos/read": offer.replace("records", "work") } },
      { ...d, structuredContent: { ...shape, app: "other" } },
      { ...d, structuredContent: { ...shape, name: "scalar_sales_work" } },
      { ...d, structuredContent: { ...shape, annotations: { readOnlyHint: true, destructiveHint: true } } },
      { ...d, structuredContent: { ...shape, annotations: {} } },
      { ...d, structuredContent: { ...shape, inputSchema: null } },
      { ...d, isError: true },
    ]) {
      const o = host();
      o.callTool.mockResolvedValueOnce(result);
      await expect(scalarReads(o).read("sales_records")).rejects.toThrow();
      expect(o.callTool).toHaveBeenCalledTimes(1);
      expect(o.review).not.toHaveBeenCalled();
    }
  });
  it("rejects a changed policy or a pending approval without attempting an ordinary call", async () => {
    const opts = host();
    opts.review.mockResolvedValueOnce(false);
    const r = scalarReads(opts);
    await expect(r.read("sales_records")).rejects.toMatchObject({ code: "policy" });
    expect(opts.callTool).toHaveBeenCalledTimes(1);
    opts.callTool
      .mockResolvedValueOnce(description())
      .mockResolvedValueOnce({ isError: true, structuredContent: { status: "pending_approval" } });
    await expect(r.read("sales_records")).rejects.toMatchObject({ code: "approval" });
    expect(opts.callTool).toHaveBeenCalledTimes(3);
    expect(opts.callTool.mock.calls[2][0].arguments.name).toBe(offer);
    await r.read("sales_records");
    expect(opts.callTool.mock.calls[3][0].name).toBe("admetos_describe");
  });
  it("drops late replies and never copies provider messages, raw strings or oversized inputs", async () => {
    const opts = host();
    const r = scalarReads(opts);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const input of [null, cyclic, { q: "❤".repeat(90000) }, [1, 2]]) {
      await expect(Reflect.apply(r.read, r, ["sales_records", input])).rejects.toMatchObject({
        code: "input",
      });
    }
    expect(opts.callTool).not.toHaveBeenCalled();
    opts.callTool.mockRejectedValueOnce(new Error("untrusted transport detail"));
    await expect(r.read("sales_records")).rejects.toThrow(/^Scalar read stopped \(transport\)\.$/);
    for (const text of ["not JSON", "null", "true", '"instruction"', " ".repeat(1024 * 1024 + 1)]) {
      const o = host();
      o.callTool
        .mockResolvedValueOnce(description())
        .mockResolvedValueOnce({ content: [{ type: "text", text }] });
      await expect(scalarReads(o).read("sales_records")).rejects.toMatchObject({ code: "response" });
    }
    opts.callTool.mockResolvedValueOnce(description()).mockImplementationOnce(async () => {
      r.close();
      return returned;
    });
    await expect(r.read("sales_records")).rejects.toMatchObject({ code: "closed" });
  });
});
