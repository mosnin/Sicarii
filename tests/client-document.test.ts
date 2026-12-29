import { describe, expect, it, vi } from "vitest";
import { CHATGPT_ID, clientDirectory, documentRevision, parseDocument } from "@/lib/oauth-client/document";
import {
  clientDocumentUrl,
  internetAddress,
  selectAddress,
  type LoadDocument,
} from "@/lib/oauth-client/transport";

const id = "https://editor.example.org/auth/client.json";
const callback = "https://editor.example.org/auth/return";
const valid = { client_id: id, client_name: "Example editor", redirect_uris: [callback] };
const doc = (extra: Record<string, unknown> = {}) => parseDocument({ ...valid, ...extra }, id);

describe("public client metadata", () => {
  it("uses the stable ChatGPT identity and exact callback when PKCE is available", () => {
    const raw = {
      client_id: CHATGPT_ID,
      client_name: "ChatGPT",
      redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
      grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      response_types: ["code"],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["private_key_jwt", "none"],
      jwks_uri: "https://chatgpt.com/oauth/jwks.json",
    };
    expect(parseDocument(raw, CHATGPT_ID)).toEqual({
      clientId: CHATGPT_ID,
      name: "ChatGPT",
      redirectUris: raw.redirect_uris,
      refresh: true,
    });
    expect(parseDocument({ ...raw, client_name: "Someone else" }, CHATGPT_ID)).toBeNull();
    expect(parseDocument({ ...raw, redirect_uris: ["https://chatgpt.com/other"] }, CHATGPT_ID)).toBeNull();
    expect(
      parseDocument({ ...raw, token_endpoint_auth_methods_supported: ["private_key_jwt"] }, CHATGPT_ID),
    ).toBeNull();
  });
  it("keeps only the reviewed fields and takes no authority from extension fields", () => {
    expect(doc({ scope: "crm:write", logo_uri: "https://editor.example.org/logo", more: 1 })).toEqual({
      clientId: id,
      name: valid.client_name,
      redirectUris: [callback],
      refresh: false,
    });
    const local = "http://127.0.0.1:3938/cb";
    const first = doc({ redirect_uris: [callback, local, callback] })!;
    const second = doc({ redirect_uris: [local, callback] })!;
    expect(documentRevision(first)).toBe(documentRevision(second));
    for (const altered of [{ ...first, name: "Rebranded" }, { ...first, refresh: true }, doc()!]) {
      expect(documentRevision(first)).not.toBe(documentRevision(altered));
    }
  });
  it.each([
    { client_name: " " },
    { client_name: "App\u202e" },
    { client_name: "x".repeat(101) },
    { client_id: id + "/new" },
    { grant_types: [] },
    { grant_types: ["refresh_token"] },
    { response_types: ["token"] },
    { client_secret: "x" },
    { jwks: { keys: [] } },
    { skip_consent: true },
    { require_pkce: false },
    { resources: ["crm"] },
    { disabled: false },
    { token_endpoint_auth_method: "private_key_jwt" },
    { token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_methods_supported: ["none"] },
    { token_endpoint_auth_methods_supported: ["none", "client_secret_basic"] },
    { token_endpoint_auth_methods_supported: "none" },
    { redirect_uris: [] },
    { redirect_uris: ["https://other.example.org/return"] },
    { redirect_uris: [callback + "#"] },
    { redirect_uris: ["http://localhost:3938/cb"] },
    { redirect_uris: ["http://127.0.0.1/cb"] },
    { redirect_uris: [callback, "https://editor.example.org/*"] },
    { redirect_uris: ["https://person@editor.example.org/login"] },
  ])("refuses unsupported registration %#", (extra) => expect(doc(extra)).toBeNull());

  it("permits a canonical HTTPS name and a public address set", () => {
    expect(clientDocumentUrl(id)?.href).toEqual(id);
    for (const bad of [
      "https://editor.example.org/",
      id + "?query",
      id + "#fragment",
      "http://editor.example.org/client.json",
      "https://editor.example.org:9443/client.json",
      "https://editor.localhost/app.json",
      "https://editor.internal/app.json",
      "https://127.0.0.1/app.json",
      "https://[::1]/app.json",
      "https://name@editor.example.org/app.json",
      "https://editor.example.org/./app.json",
    ])
      expect(clientDocumentUrl(bad)).toBeNull();
    const v4 = { address: "1.1.1.1", family: 4 },
      v6 = { address: "2606:4700:4700::1111", family: 6 };
    expect(selectAddress([v6, v4])).toEqual(v4);
    expect(selectAddress([v6])).toEqual(v6);
    expect(() => selectAddress([])).toThrow();
    expect(() => selectAddress([{ ...v4, family: 6 }])).toThrow();
    for (const bad of [
      "",
      "127.0.0.1",
      "10.0.0.7",
      "172.16.5.8",
      "192.168.1.1",
      "169.254.5.5",
      "100.64.0.1",
      "0.0.0.0",
      "203.0.113.9",
      "225.1.1.1",
      "::1",
      "fc00::1",
      "::ffff:127.0.0.1",
      "fe80::1",
      "2001:db8::1",
      "2002::1",
    ]) {
      expect(internetAddress(bad)).toBe(false);
      expect(() => selectAddress([v4, { address: bad, family: bad.includes(":") ? 6 : 4 }])).toThrow();
    }
  });
});
describe("bounded client directory", () => {
  it("deduplicates concurrent reads, subtracts Age and conditionally renews a document", async () => {
    let time = 0;
    const load = vi.fn(async (url: URL, signal: AbortSignal, tag?: string) => {
      expect(url.href).toBe(id);
      expect(signal.aborted).toBe(false);
      if (tag === '"version1"')
        return new Response(null, { status: 304, headers: { "cache-control": "max-age=7200" } });
      return Response.json(valid, {
        headers: { etag: '"version1"', "cache-control": "public, max-age=45", age: "40" },
      });
    });
    const read = clientDirectory(load, () => time);
    const entries = await Promise.all(Array.from({ length: 50 }, () => read(id)));
    expect(entries.every((d) => d?.name === valid.client_name)).toBe(true);
    time += 4999;
    expect(await read(id)).toEqual(doc());
    expect(load).toHaveBeenCalledTimes(1);
    time++;
    expect(await read(id)).toEqual(doc());
    expect(load.mock.calls[1][2]).toEqual('"version1"');
    time += 299999;
    await read(id);
    expect(load).toHaveBeenCalledTimes(2);
    time++;
    await read(id);
    expect(load).toHaveBeenCalledTimes(3);
  });
  it.each(["no-store", "private, max-age=60"])("respects %s and discards validators", async (policy) => {
    const load = vi.fn<LoadDocument>(async () =>
      Response.json(valid, { headers: { etag: '"v"', "cache-control": policy } }),
    );
    const read = clientDirectory(load);
    expect(await read(id)).toEqual(doc());
    await read(id);
    expect(load.mock.calls[1][2]).toBeUndefined();
  });
  it("never serves an expired document on a failed revalidation and recovers", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(Response.json(valid, { headers: { etag: '"a"', "cache-control": "no-cache" } }))
      .mockRejectedValueOnce(new DOMException("Timeout", "TimeoutError"))
      .mockResolvedValueOnce(Response.json({ ...valid, redirect_uris: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(Response.json(valid));
    const read = clientDirectory(load);
    expect(await read(id)).toEqual(doc());
    for (let i = 0; i < 3; i++) expect(await read(id)).toBeNull();
    expect(await read(id)).toEqual(doc());
    expect(load.mock.calls[3][2]).toBeUndefined();
  });
  it("limits response size, content type and available slots", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(Response.redirect(callback))
      .mockResolvedValueOnce(Response.json(valid, { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(valid)))
      .mockResolvedValueOnce(Response.json({ ...valid, junk: "x".repeat(5120) }))
      .mockResolvedValueOnce(Response.json(valid, { headers: { "content-length": "5121" } }))
      .mockResolvedValueOnce(
        new Response(new Uint8Array([255]), { headers: { "content-type": "application/json" } }),
      );
    const read = clientDirectory(load);
    expect(await read("invalid")).toBeNull();
    for (let i = 0; i < 6; i++) expect(await read(id)).toBeNull();
    expect(load).toHaveBeenCalledTimes(6);

    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const directory = clientDirectory(async (url) => {
      await hold;
      return Response.json({ ...valid, client_id: url.href });
    });
    const parallel = Array.from({ length: 16 }, (_, i) => directory(id + i));
    expect(await directory(id + "extra")).toBeNull();
    release();
    expect((await Promise.all(parallel)).every(Boolean)).toEqual(true);
    expect(await directory(id + "extra")).toBeTruthy();
  });
});
