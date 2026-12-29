import {expect,it} from "vitest";
import {AccountGraph,buildBrief,prioritize} from "../../src/lib/commercial/intelligence";
import {stageExit,type DealEvidence} from "../../src/lib/commercial/pipeline";

it("keeps a buyer brief sourced and account specific",()=>{
  const g=new AccountGraph();
  const f={accountId:"a",text:"more capacity",topic:"growth",speaker:"buyer",observedAt:"2026-12-19",confidence:"stated" as const};
  g.add(f);
  g.add({...f,accountId:"b",text:"another account"});
  g.add({...f,text:"guess",confidence:"inferred"});
  g.add({...f,text:"unconfirmed",speaker:undefined});
  const person={name:"Ada",id:"u",role:"head"};
  expect(buildBrief(g,"a",person).bullets.map(b=>b.text)).toEqual(["more capacity"]);
  expect(buildBrief(g,"missing",person).bullets).toEqual([]);
});
it("prefers a fresh equivalent signal",()=>{
  const leads=["2026-01-01","2026-12-18"].map(at=>({id:at,accountId:"a",name:"contact",signals:[{kind:"pricing_page" as const,at}]}));
  expect(prioritize(leads,new Date("2026-12-19"))[0]?.lead.id).toBe("2026-12-18");
});
it("requires citations, finite quote values, bounded adoption and dates",()=>{
  const d:DealEvidence={contactsEngaged:["u"],meddpicc:{identify_pain:{value:"cost",evidence:"  "}},quoteUsd:Infinity,adoptionPct:2,signedAt:"not a date"};
  for(const stage of ["discovery","proposal","adopted","closed_won"] as const)expect(stageExit(stage,d).passed).toBe(false);
});
