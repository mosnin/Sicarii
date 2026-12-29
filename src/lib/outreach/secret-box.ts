// AES-256-GCM sealing for mailbox credentials and webhook secrets. The key is
// MAILBOX_SECRET_KEY: 32 bytes, base64 or hex. Sealed format:
// "v1:<iv b64>:<tag b64>:<ciphertext b64>". Never log a sealed or open value.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { OpError } from "@/lib/op-error";

function key(): Buffer {
  const raw = process.env.MAILBOX_SECRET_KEY;
  if (!raw) throw new OpError("Mailbox encryption is not configured (MAILBOX_SECRET_KEY).", 501);
  const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (buf.length !== 32) throw new OpError("MAILBOX_SECRET_KEY must be 32 bytes (base64 or hex).", 501);
  return buf;
}

export function isSecretBoxConfigured(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

export function seal(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${ct.toString("base64")}`;
}

export function open(sealed: string): string {
  const [v, iv, tag, ct] = sealed.split(":");
  if (v !== "v1" || !iv || !tag || !ct) throw new OpError("Unreadable sealed secret", 500);
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
}

export function sealJson(value: unknown): string {
  return seal(JSON.stringify(value));
}

export function openJson<T>(sealed: string): T {
  return JSON.parse(open(sealed)) as T;
}
