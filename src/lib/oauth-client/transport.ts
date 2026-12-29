// Resolve all addresses before the TLS connection. Use a fresh, pinned
// socket, retain certificate verification for the public hostname and never
// forward a request header or follow a redirect. This transport is used only
// by the signed-in client registration path.
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";

const reserved = new BlockList();
for (const range of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
]) {
  const [addr, prefix] = range.split("/");
  reserved.addSubnet(addr, Number(prefix), "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  reserved.addSubnet(address, bits, "ipv6");

export function internetAddress(address: string) {
  if (address.includes("%")) return false;
  const family = isIP(address);
  if (family === 4) return !reserved.check(address, "ipv4");
  return family === 6 && globalV6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}

type Address = { address: string; family: number };

export function selectAddress(rows: Address[]) {
  if (!rows.length || rows.some((r) => !internetAddress(r.address) || r.family !== isIP(r.address)))
    throw new Error("Client address unavailable");
  return rows.find((a) => a.family === 4) ?? rows[0];
}

export type LoadDocument = (url: URL, signal: AbortSignal, etag?: string) => Promise<Response>;

export function clientDocumentUrl(id: string) {
  if (!id.startsWith("https://") || id.length > 2048 || /[?#]/.test(id)) return null;
  try {
    const url = new URL(id);
    if (
      url.href !== id ||
      url.port ||
      url.username ||
      url.password ||
      url.pathname === "/" ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/.test(url.hostname) ||
      /\.(?:localhost|local|internal|home\.arpa)$/.test(url.hostname)
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

export const fetchDocument: LoadDocument = async (url, signal, etag) => {
  if (!clientDocumentUrl(url.href)) throw new Error("Invalid metadata address");
  // Resolving through the request lookup hook also bounds a slow DNS
  // operation by the request deadline. Do not install a second resolver.
  return new Promise<Response>((resolve, reject) => {
    const call = request(
      url,
      {
        method: "GET",
        agent: false,
        signal,
        maxHeaderSize: 8192,
        headers: {
          accept: "application/json",
          "accept-encoding": "identity",
          ...(etag ? { "if-none-match": etag } : {}),
        },
        lookup(host, options, callback) {
          lookup(host, { all: true, verbatim: true })
            .then(selectAddress)
            .then(
              ({ address, family }) =>
                options.all ? callback(null, [{ address, family }]) : callback(null, address, family),
              () => callback(new Error("Client address unavailable"), "", 4),
            );
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status !== 200 && status !== 304) {
          res.destroy();
          reject(new Error("Client document unavailable"));
          return;
        }
        const headers = new Headers();
        for (const name of ["content-type", "content-length", "cache-control", "etag", "age"] as const) {
          const value = res.headers[name];
          if (typeof value === "string") headers.set(name, value);
        }
        if (status === 304) res.resume();
        const body = status === 200 ? (Readable.toWeb(res) as ReadableStream<Uint8Array>) : null;
        resolve(new Response(body, { status, headers }));
      },
    );
    call.on("error", reject);
    call.end();
  });
};
