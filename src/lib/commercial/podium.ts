import { z } from "zod";
import { classifyReply } from "../signals/reply";
import { reviewRecommendation } from "./recommendation";

const id = z.string().regex(/^[A-Za-z0-9_]{1,96}$/);
const ref = z.string().regex(/^[a-f0-9]{64}$/);
const proposal = z.object({
  schema:z.literal("podium.review.v1"), source:z.literal("adm://podium"),
  org:id, installation:id, conversation:ref, turn:ref, revision:z.number().int().positive().safe(),
  grant:id, attention:z.enum(["person","review","confirmed"]), at:z.string().datetime(),
}).strict();

// The trusted resolver supplies the current evidence and the organization bound
// to the authenticated subscription. Never populate this argument from the offer.
export interface ReviewContext {
  org:string; installation:string; accountId:string; contactId:string; grant:string;
  permission:"commercial_review"|"revoked"; expiresAt:number; suspended:boolean;
  current:{ conversation:string; turn:string; revision:number; role:"customer"|"agent";
    accountId:string; contactId:string; body:string; at:string };
  opportunity:Parameters<typeof reviewRecommendation>[0];
}
export interface ReviewCursor {
  key:string; revision:number; turn:string; grant:string; accountId:string; contactId:string;
  attention:string;
}

/** Advisory, pure transition. No CRM writes, outreach authorization or forecast updates. */
export function assessPodium(raw:unknown, ctx:ReviewContext, now:number, previous?:ReviewCursor) {
  const parsed=proposal.safeParse(raw);
  if (!parsed.success) return {kind:"invalid"} as const;
  const p=parsed.data;
  const t=ctx.current;
  if(p.org!==ctx.org || p.installation!==ctx.installation || p.conversation!==t.conversation ||
     !ctx.accountId || !ctx.contactId || t.accountId!==ctx.accountId || t.contactId!==ctx.contactId)
    return {kind:"unbound"} as const;
  const key=JSON.stringify([p.org,p.installation,p.conversation]);
  if (previous && previous.key!==key) return {kind:"unbound"} as const;
  if(ctx.permission!=="commercial_review" || p.grant!==ctx.grant || !Number.isFinite(now) ||
     !Number.isFinite(ctx.expiresAt) || ctx.expiresAt<=now || ctx.suspended!==false)
    return {kind:"withheld"} as const;
  if(p.revision!==t.revision || p.turn!==t.turn || t.role!=="customer" ||
     t.at!==p.at || Date.parse(p.at)>now || !t.body.trim() || t.body.length>8192 ||
     (previous && previous.revision>p.revision)) return {kind:"stale"} as const;
  const intent=classifyReply({body:t.body});
  if(intent==="opt_out" || intent==="declined" || intent==="automated") return {kind:"withheld"} as const;
  const cursor:ReviewCursor={key,revision:p.revision,turn:p.turn,grant:p.grant,
    accountId:ctx.accountId,contactId:ctx.contactId,attention:p.attention};
  if (previous?.revision===p.revision) {
    const same=previous.turn===p.turn && previous.grant===p.grant && previous.attention===p.attention &&
      previous.accountId===ctx.accountId && previous.contactId===ctx.contactId;
    return {kind:same?"duplicate":"conflict"} as const;
  }
  const recommendation=reviewRecommendation({...ctx.opportunity,buyerRequest:intent==="buying",
    blocked:ctx.opportunity.blocked || p.attention!=="confirmed"});
  return {kind:"observation",cursor,recommendation,at:p.at} as const;
}
