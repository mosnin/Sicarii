// Node 24. Compare a synthetic response with the installed TellMe producer.
import { pathToFileURL } from "node:url";
const { responseSubmittedData, RESPONSE_SUBMITTED } = await import(pathToFileURL(process.argv[2]).href);
const answers = [["email","buyer@example.test"],["name","Test Buyer"],["company","Sample Works"]]
  .map(([fieldKey,value]) => ({ fieldKey, label: fieldKey, type: fieldKey === "email" ? "email" : "short_text", value }));
const time = "2026-12-09T10:00:00.000Z";
const cases = [];
for (const shareRespondent of [false,true]) for (const grant of [false,true]) {
  const input = responseSubmittedData({
    formTitle: "Demo", formId: "form", submissionId: "one", completedAt: Date.parse(time), answers,
    shareRespondent, campaignGrant: grant ? { orgId: "org1", reference: "11111111-1111-4111-8111-111111111111", policyVersion: "v1" } : undefined,
  });
  cases.push({ shareRespondent, grant, event: { ...input, id: "response01", time, orgid: "org1", source: "adm://tellme", type: RESPONSE_SUBMITTED } });
}
console.log(JSON.stringify(cases, null, 2));
