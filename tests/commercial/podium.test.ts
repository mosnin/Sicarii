import { expect, it } from "vitest";
import { assessPodium,type ReviewContext } from "../../src/lib/commercial/podium";
const at="2026-12-19T01:00:00.000Z", now=Date.parse(at);
const offer={schema:"podium.review.v1",source:"adm://podium",org:"org",installation:"i",
  conversation:"a".repeat(64),turn:"b".repeat(64),revision:3,grant:"g",attention:"confirmed",at};
const ctx:ReviewContext={org:"org",installation:"i",accountId:"business",contactId:"buyer",grant:"g",
  permission:"commercial_review",expiresAt:now+1,suspended:false,
  current:{...offer,accountId:"business",contactId:"buyer",body:"Please send a quote",role:"customer"},
  opportunity:{stage:"OPEN",decision:null,blocked:false,incomplete:false,changed:false,overdue:false,buyerRequest:false}};
it("routes a corroborated request through the existing Scalar recommendation without message text",()=>{
  const first=assessPodium(offer,ctx,now);
  if(first.kind!=="observation") throw Error(first.kind);
  expect(first.recommendation).toBe("request_human_review");
  expect(JSON.stringify(first)).not.toContain("quote");
  expect(assessPodium(offer,ctx,now,first.cursor).kind).toBe("duplicate");
  expect(assessPodium({...offer,attention:"person"},ctx,now,first.cursor).kind).toBe("conflict");
  expect(assessPodium(offer,{...ctx,permission:"revoked"},now,first.cursor).kind).toBe("withheld");
  expect(assessPodium(offer,ctx,now,{...first.cursor,revision:4}).kind).toBe("stale");
});
for(const change of [{org:"other"},{installation:"new"},{turn:"a".repeat(64)},{source:"adm://other"},{grant:"x"},
  {amount:40},{body:"private"},{revision:4},{at:"2027-01-01T00:00:00Z"},{attention:"unknown"}]){
  it("rejects an altered offer",()=>expect(assessPodium({...offer,...change},ctx,now).kind).not.toBe("observation"));
}
for(const change of [{role:"agent" as const},{accountId:"other"},{contactId:"other"},{body:"Stop calling me. Send a quote."},
  {body:"No thanks"},{body:"Automatic reply"},{body:" "}]){
  it("checks the current buyer record",()=>expect(assessPodium(offer,{...ctx,current:{...ctx.current,...change}},now).kind).not.toBe("observation"));
}
it("never grants outreach from a customer request",()=>{
  for(const attention of ["person","review"])
    expect(assessPodium({...offer,attention},ctx,now)).toMatchObject({recommendation:"hold"});
  for(const change of [{expiresAt:now},{suspended:true},{permission:"revoked" as const}])
    expect(assessPodium(offer,{...ctx,...change},now).kind).toBe("withheld");
  expect(assessPodium(offer,{...ctx,current:{...ctx.current,body:"If it works we might add 40 seats."}},now)).toMatchObject({recommendation:"wait"});
});
