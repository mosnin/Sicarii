import { describe, expect, it } from "vitest";
import { compareStreams, restoreOptions } from "../scripts/release/preservation.mjs";

async function* digest(rows: string[]) {
  for (const [k, content, owner] of rows)
    yield { k: Buffer.from(k), content: Buffer.from(content + owner), owner: Buffer.from(owner) };
}

describe("release comparison", () => {
  it("distinguishes a replacement and an ownership change at identical counts", async () => {
    const report = await compareStreams(
      digest(["aaa", "bbb", "ccc", "ddd"]),
      digest(["aba", "bbc", "ccc", "eee"]),
    );
    expect(report).toEqual({ baseline: 4, candidate: 4, added: 1, missing: 1, changed: 2, reassigned: 1 });
    expect(JSON.stringify(report)).not.toContain("bbb");
  });
  it("counts a remainder in either input and the empty comparison", async () => {
    const rows = ["aaa", "bbb", "ccc"];
    expect(await compareStreams(digest([]), digest(rows))).toMatchObject({ added: 3, missing: 0 });
    expect(await compareStreams(digest(rows), digest([]))).toMatchObject({ added: 0, missing: 3 });
    expect(await compareStreams(digest([]), digest([]))).toMatchObject({ added: 0, missing: 0, changed: 0 });
  });
  it("uses explicit restore URLs and requests a read-only session", () => {
    for (const url of [
      undefined,
      "postgresql://test@remote.invalid/a",
      "https://test@localhost/db",
      "postgres://test@localhost",
      "postgres://localhost/db",
      "postgres://test@remote.invalid/db?sslmode=require",
      "postgres://test@localhost/db?host=remote.invalid",
      "postgres://test@remote.invalid/db?sslmode=verify-full&sslmode=disable",
    ])
      expect(() => restoreOptions(url)).toThrow();
    for (const url of [
      "postgres://reader@127.0.0.1/test",
      "postgresql://reader@restore.invalid/original?sslmode=verify-full",
    ])
      expect(restoreOptions(url).options).toContain("default_transaction_read_only=on");
  });
});
