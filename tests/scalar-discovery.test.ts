import { describe, it, expect, vi } from "vitest";
import { discoverScalarTools } from "../plugins/scalar/discovery.mjs";

const workspace = { id: "org_123", slug: "team" };
const initializeResult = { _meta: { "com.admetos/workspace": workspace } };
const filter = "com.admetos/tool-filter";
const spec = (name: string) => ({ name: "scalar_" + name, inputSchema: { type: "object", properties: {} } });
const base = { workspace, initializeResult, names: ["sales_work", "sales_guide", "unknown"] };
const response = { _meta: { [filter]: { app: "scalar" } }, tools: [spec("sales_guide"), spec("sales_work")] };
const request = (data: unknown) =>
  discoverScalarTools({ ...base, listTools: async () => data, signal: undefined });

describe("single product discovery on Admetos", () => {
  it("requests local names once and returns only qualified definitions in assignment order", async () => {
    const listTools = vi.fn(async () => response);
    const signal = new AbortController().signal;
    const result = await discoverScalarTools({ ...base, listTools, signal });
    expect(listTools).toHaveBeenCalledTimes(1);
    expect(listTools).toHaveBeenCalledWith(
      { _meta: { [filter]: { app: "scalar", names: base.names } } },
      signal,
    );
    expect(result).toEqual({ tools: [spec("sales_work"), spec("sales_guide")], unavailable: ["unknown"] });
    expect(await request({ ...response, tools: [] })).toEqual({ tools: [], unavailable: base.names });
  });
  it("rejects invalid workspace, ambiguous names and oversized requests before transport", async () => {
    const listTools = vi.fn(async () => response);
    for (const change of [
      { workspace: { ...workspace, id: "different" } },
      { workspace: { ...workspace, slug: "other" } },
      { initializeResult: {} },
      { names: [] },
      { names: ["a", "a"] },
      { names: ["a.b"] },
      { names: ["A"] },
      { names: ["x".repeat(58)] },
      { names: Array.from({ length: 101 }, (_, i) => "n" + i) },
      { names: [null] },
    ])
      await expect(
        discoverScalarTools({ ...base, ...change, listTools, signal: undefined }),
      ).rejects.toThrow();
    expect(listTools).not.toHaveBeenCalled();
  });
  it("never accepts an unfiltered, mixed, repeated or paged catalog", async () => {
    for (const result of [
      { tools: response.tools },
      { ...response, error: { code: -32602 } },
      { ...response, _meta: { [filter]: { app: "other" } } },
      { ...response, nextCursor: "1" },
      { ...response, tools: [spec("sales_work"), spec("sales_work")] },
      { ...response, tools: [spec("sales_finish")] },
      { ...response, tools: [{ ...spec("sales_work"), name: "other_sales_work" }] },
      { ...response, tools: [{ ...spec("sales_work"), inputSchema: { type: "string" } }] },
      { ...response, tools: [null] },
      undefined,
    ])
      await expect(request(result)).rejects.toThrow("unconfirmed");
  });
  it("discards a reply when the host closes the connection and keeps transport details private", async () => {
    const controller = new AbortController();
    const listTools = vi.fn(async () => {
      controller.abort();
      return response;
    });
    const call = () => discoverScalarTools({ ...base, listTools, signal: controller.signal });
    await expect(call()).rejects.toThrow("closed");
    await expect(call()).rejects.toThrow("closed");
    expect(listTools).toHaveBeenCalledTimes(1);
    await expect(
      discoverScalarTools({
        ...base,
        listTools: async () => {
          throw Error("private");
        },
        signal: undefined,
      }),
    ).rejects.toThrow(/^Scalar discovery stopped \(transport\)\.$/);
  });
});
