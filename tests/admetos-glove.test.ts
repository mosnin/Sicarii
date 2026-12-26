import { describe, expect, it } from "vitest";

import { gloveIdentity, readGloveActivity } from "@/lib/admetos/glove";
import { GLOVE_ACTIVITY } from "@/lib/admetos/intake";
import type { InboundEnvelope } from "@/lib/admetos/bus";

const person = { email: "zoe@monument.test", name: "Zoë Law", company: "Monument Ltd" };
const orgid = "org_glovelab";
const base = {
  id: "evt_glovelab", orgid, type: GLOVE_ACTIVITY, source: "adm://glove", subject: "urn:admetos:glove:prospect:lead1",
};
const data = {
  purpose: "crm_continuity_v1", identity: gloveIdentity(orgid, person), origin: "reviewed", activity: "prospect",
  object: { is: "person", title: person.name, org: person.company, email: person.email },
};
const valid: InboundEnvelope = { ...base, data };

describe("Glove CRM handoffs", () => {
  it("binds the complete identity and organization", () => {
    expect(readGloveActivity(valid)?.subject).toBe(base.subject);
    expect(gloveIdentity(orgid, { email: "Zoe@monument.test", name: "Zoe-Law", company: "Monument Inc." })).toBe(data.identity);
    expect(readGloveActivity({ ...valid, orgid: "org_another" })).toBeNull();
    for (const patch of [{ email: "" }, { company: "" }, { name: "" }, { email: "zoe@gmail.com" }, { name: "Zoë…" }])
      expect(gloveIdentity(orgid, { ...person, ...patch })).toBeNull();
    for (const patch of [{ email: "other@monument.test" }, { name: "Zoe Lane" }, { company: "Other Company" }])
      expect(gloveIdentity(orgid, { ...person, ...patch })).not.toBe(data.identity);
  });
  it("rejects broad events, missing purpose, substituted identities and unrelated authority", () => {
    for (const patch of [{ type: "com.admetos.glove.prospect.created" }, { source: "adm://tellme" }, { subject: "urn:admetos:glove:demo:id" }])
      expect(readGloveActivity({ ...valid, ...patch })).toBeNull();
    for (const patch of [{ purpose: "sales" }, { origin: "linked" }, { consent: true },
      { object: { ...data.object, phone: "123" } }, { object: { ...data.object, org: "Different" } }])
      expect(readGloveActivity({ ...valid, data: { ...data, ...patch } })).toBeNull();
  });
  it("requires a typed link to a single Scalar contact for demo activity", () => {
    const subject = "urn:admetos:glove:demo:room";
    const link = { is: "person", rel: "about", urn: "urn:admetos:scalar:contact:buyer" };
    const demo = {
      ...data, activity: "scheduled", origin: "linked", links: [link], revision: "1",
      object: { is: "meeting", title: "Product demo", starts: "2026-12-30T12:00:00.000Z" },
    };
    const event = { ...base, subject, data: demo };
    expect(readGloveActivity(event)?.target).toBe("buyer");
    for (const patch of [{ links: [] }, { revision: "0" }, { links: [link, link] }, { links: [{ ...link, urn: subject }] }, { origin: "reviewed" }])
      expect(readGloveActivity({ ...event, data: { ...demo, ...patch } })).toBeNull();
  });
});
