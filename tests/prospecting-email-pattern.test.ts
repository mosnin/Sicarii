// Free email pattern inference: harvesting published addresses (incl.
// Cloudflare protection and [at]/[dot] spelling), learning a format only from
// unambiguous matches, and refusing guesses another colleague could own.
import { describe, it, expect } from "vitest";
import {
  decodeCfEmail,
  genericInbox,
  guessAddress,
  harvestEmails,
  learnPattern,
  publishedAddressFor,
  renderLocal,
  splitPersonName,
} from "@/lib/prospecting/email-pattern";

function cfEncode(email: string, key = 0x5a): string {
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return hex(key) + [...email].map((c) => hex(c.charCodeAt(0) ^ key)).join("");
}

describe("decodeCfEmail", () => {
  it("decodes Cloudflare's XOR hex", () => {
    expect(decodeCfEmail(cfEncode("jane.doe@acme.com"))).toBe("jane.doe@acme.com");
  });
  it("rejects junk", () => {
    expect(decodeCfEmail("zz")).toBeNull();
    expect(decodeCfEmail("abc")).toBeNull();
  });
});

describe("harvestEmails", () => {
  it("finds plain, mailto, entity, Cloudflare and spelled-out addresses on the company domain only", () => {
    const html = `
      <p>Write to sam@acme.com.</p>
      <a href="mailto:Jane.Doe%40acme.com?subject=hi">Email Jane</a>
      <span>bob&#64;acme&#46;com</span>
      <a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${cfEncode("kim@acme.com")}">[email protected]</a>
      <a href="/cdn-cgi/l/email-protection#${cfEncode("lee@sales.acme.com")}">mail</a>
      <p>pat [at] acme [dot] com</p>
      <p>Our partner: someone@other.com</p>
      <img src="logo@2x.png">
      <p>meet at noon</p>
    `;
    const found = harvestEmails(html, "acme.com").sort();
    expect(found).toEqual(["bob@acme.com", "jane.doe@acme.com", "kim@acme.com", "lee@sales.acme.com", "pat@acme.com", "sam@acme.com"]);
  });
});

describe("renderLocal / splitPersonName", () => {
  it("renders every pattern and folds accents", () => {
    const p = splitPersonName("José María Núñez")!;
    expect(renderLocal("first.last", p)).toBe("jose.nunez");
    expect(renderLocal("flast", p)).toBe("jnunez");
    expect(renderLocal("firstl", p)).toBe("josen");
    expect(renderLocal("f.last", p)).toBe("j.nunez");
    expect(renderLocal("last", p)).toBe("nunez");
    expect(renderLocal("first", p)).toBe("jose");
  });
  it("needs a last name for last-based patterns", () => {
    expect(renderLocal("first.last", { first: "Cher" })).toBeNull();
  });
});

describe("learnPattern", () => {
  const people = [splitPersonName("Jane Doe")!, splitPersonName("Mark Smith")!, splitPersonName("Ana Lopez")!];

  it("learns from unambiguous matches and ignores role inboxes", () => {
    const learned = learnPattern(["jane.doe@acme.com", "mark.smith@acme.com", "info@acme.com"], people);
    expect(learned?.pattern).toBe("first.last");
    expect(learned?.evidence).toHaveLength(2);
  });

  it("skips a local part that two people could own", () => {
    // "sam" is first for Sam Lee AND last for Ana Sam: ambiguous, no vote.
    const twoReadings = [splitPersonName("Sam Lee")!, splitPersonName("Ana Sam")!];
    expect(learnPattern(["sam@acme.com"], twoReadings)).toBeNull();
  });

  it("learns nothing on a tie between formats", () => {
    expect(learnPattern(["jane.doe@acme.com", "msmith@acme.com"], people)).toBeNull();
  });

  it("learns nothing from addresses that match nobody on the site", () => {
    expect(learnPattern(["bossman@acme.com"], people)).toBeNull();
  });
});

describe("guessAddress", () => {
  it("guesses from the pattern", () => {
    expect(guessAddress("flast", splitPersonName("Jane Doe")!, [splitPersonName("Mark Smith")!], "acme.com")).toBe("jdoe@acme.com");
  });

  it("refuses when another named person would own the same address", () => {
    const samA = splitPersonName("Sam Taylor")!;
    const samB = splitPersonName("Sam Brooks")!;
    expect(guessAddress("first", samA, [samA, samB], "acme.com")).toBeNull();
    // Under first.last they are distinct.
    expect(guessAddress("first.last", samA, [samA, samB], "acme.com")).toBe("sam.taylor@acme.com");
  });

  it("refuses when the pattern needs a missing part", () => {
    expect(guessAddress("first.last", { first: "Prince" }, [], "acme.com")).toBeNull();
  });
});

describe("publishedAddressFor / genericInbox", () => {
  it("only attaches an address that belongs to exactly this person", () => {
    const jane = splitPersonName("Jane Doe")!;
    const people = [jane, splitPersonName("Jake Doe")!];
    // "jdoe" fits both Jane and Jake under flast: ambiguous, not attached.
    expect(publishedAddressFor(jane, ["jdoe@acme.com"], people)).toBeNull();
    expect(publishedAddressFor(jane, ["jane.doe@acme.com"], people)).toBe("jane.doe@acme.com");
  });

  it("prefers info, then hello, office, contact", () => {
    expect(genericInbox(["office@a.com", "hello@a.com"])).toBe("hello@a.com");
    expect(genericInbox(["sam@a.com"])).toBeNull();
  });
});
