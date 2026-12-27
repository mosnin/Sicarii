import { z } from "zod";
import { cappedRequest } from "@/lib/rate-limit";
import { salesLimit, salesReadLimit } from "@/lib/sales/human-limit";
import { runResearch } from "@/lib/sales/research-spec";
import { executeResearch, recoverResearch, applyResearch } from "@/lib/sales/research-job";
import { operations, operatingWindow } from "@/lib/sales/operations";
import { observed } from "@/lib/admetos/observability";
import { isResearchConfigured } from "@/lib/research-operations";
import { requireSameView } from "@/lib/admetos/scope";
import { OpError } from "@/lib/op-error";
import { humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { propose, decide } from "@/lib/sales/plans/control";
import { readPlans } from "@/lib/sales/plans/read";
import * as work from "@/lib/sales/work";
import * as graph from "@/lib/sales/graph";
import * as mail from "@/lib/sales/domains";
import * as kb from "@/lib/sales/knowledge";
import * as budget from "@/lib/sales/research-ledger";
import * as review from "@/lib/sales/research-review";
import { cacheEnabled } from "@/lib/sales/research-execution";
import { checkResearchTarget } from "@/lib/sales/research-access";
import { emailLookup } from "@/lib/sales/work-email";
import { accountLookup } from "@/lib/sales/account-matches";
import { annotateCompanies, saveCompany, acceptCompany } from "@/lib/sales/research-company";
import { lookup, prospects, addresses, accounts } from "@/lib/sales/treg";

const readViews = new Set([
  "graph",
  "sources",
  "domains",
  "mailbox_history",
  "research",
  "research_plans",
  "history",
  "matches",
  "plan",
  "task",
  "operations",
]);
export function GET(req: Request) {
  const view = new URL(req.url).searchParams.get("view");
  const name = view && readViews.has(view) ? view : "read";
  return observed("scalar.sales." + name, () => readSales(req, view), req.headers.get("traceparent"), 2);
}
function readSales(req: Request, view: string | null) {
  const { bucket, limit } = salesReadLimit(view);
  return humanRoute("GET sales", bucket, limit, async ({ userId, actorId, admin }) => {
    requireSameView(req, userId, actorId);
    const c = { userId, actor: "human:" + actorId };
    const params = new URL(req.url).searchParams;
    if (params.get("view") === "research_plans") {
      const values: Record<string, unknown> = Object.fromEntries(params);
      delete values.view;
      for (const field of ["take", "run"]) if (params.has(field)) values[field] = Number(params.get(field));
      return readPlans(c, values);
    }
    if (params.get("view") === "operations") {
      const hours = params.get("hours");
      const parsed = operatingWindow.safeParse({
        hours: hours === null ? undefined : Number(hours),
        detail: true,
      });
      if (!parsed.success) throw new OpError("Choose 1, 6 or 24 hours.");
      return { admin, operations: await operations(c, parsed.data) };
    }
    if (params.get("view") === "graph") {
      if (!admin) throw new OpError("Workspace admin required.", 403);
      return graph.graphStatus(c);
    }
    if (params.get("view") === "sources") return { admin, sources: await kb.approved(userId) };
    if (params.get("view") === "domains") {
      const parsed = mail.page.safeParse(Object.fromEntries(params));
      if (!parsed.success) throw new OpError("Check the address filter and page.");
      return { admin, ...(await mail.mailboxPage(c, parsed.data, admin)) };
    }
    if (params.get("view") === "mailbox_history") {
      if (!admin) throw new OpError("Workspace admin required.", 403);
      const parsed = mail.receiptPage.safeParse(Object.fromEntries(params));
      if (!parsed.success) throw new OpError("Invalid mailbox request or revision.");
      return mail.domainHistory(c, parsed.data);
    }
    if (params.get("view") === "research")
      return {
        admin,
        research: await budget.researchSummary(c, admin),
        cache: cacheEnabled(),
        available: isResearchConfigured(),
      };
    if (params.get("view") === "history") {
      if (!admin) throw new OpError("Workspace admin required.", 403);
      const parsed = budget.historyFilter.safeParse(Object.fromEntries(params));
      if (!parsed.success) throw new OpError("Invalid history filter.");
      return budget.history(c, parsed.data);
    }
    if (params.get("view") === "matches") {
      if (!admin) throw new OpError("Workspace admin required.", 403);
      const parsed = budget.ticket.safeParse({ id: params.get("id") });
      if (!parsed.success) throw new OpError("Invalid research request.");
      return review.review(c, parsed.data.id);
    }
    if (params.get("view") === "plan") {
      const q = work.plan.safeParse(Object.fromEntries(params));
      if (!q.success) throw new OpError("Invalid project.");
      return work.humanPlan(c, q.data);
    }
    if (params.get("view") === "task") {
      const q = work.inspect.safeParse(Object.fromEntries(params));
      if (!q.success) throw new OpError("Invalid task.");
      return work.detail(c, q.data);
    }
    const q = work.query.safeParse(Object.fromEntries(params));
    if (!q.success) throw new OpError("Invalid project filter");
    return { admin, ...(await work.readWork(c, q.data)) };
  });
}
const byId = z.object({ id: z.string().uuid() });
export function POST(req: Request) {
  return humanRoute("POST sales", "sales-submit", 90, async ({ userId, actorId, admin }) => {
    if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
      throw new OpError("JSON required.");
    requireSameView(req, userId, actorId);
    const c = { userId, actor: "human:" + actorId };
    const body = await cappedRequest(req, 256 * 1024);
    if (!body) throw new OpError("Keep the request within 256 KB.", 413);
    const { action, data } = await parseBody(
      body,
      z.object({
        action: z.enum([
          "create",
          "batch",
          "claim",
          "finish",
          "report",
          "renew",
          "request",
          "publish",
          "revoke",
          "configure",
          "graph",
          "release",
          "quote",
          "buy",
          "approve",
          "provision",
          "registration",
          "dns",
          "withdraw_mailbox",
          "reconcile_mailbox",
          "prospects",
          "accounts",
          "addresses",
          "save_company",
          "propose_research_plan",
          "pause_research_plan",
          "approve_research_plan",
          "close_research_plan",
          "run_research",
          "apply_research",
          "limits",
          "reconcile",
          "accept",
        ]),
        data: z.unknown(),
      }),
    );
    const parse = <T extends z.ZodType>(schema: T): z.infer<T> => {
      const value = schema.safeParse(data);
      if (!value.success)
        throw new OpError(
          "Check " + value.error.issues[0].path.join(".") + ". " + value.error.issues[0].message,
        );
      return value.data;
    };
    return observed(
      "scalar.sales." + action,
      async () => {
        const limited = await salesLimit({ userId, actorId, admin }, action);
        if (limited) return limited;
        switch (action) {
          case "propose_research_plan":
            return propose(c, data);
          case "pause_research_plan":
            return decide(c, "pause", data);
          case "approve_research_plan":
          case "close_research_plan":
            if (!admin) throw new OpError("Workspace admin required.", 403);
            return decide(c, action === "approve_research_plan" ? "approve" : "close", data);
          case "create":
            return work.createProject(c, parse(work.create));
          case "batch":
            return work.addTasks(c, parse(work.batch));
          case "claim":
            return work.claimTasks(c, parse(work.claim));
          case "finish":
            return work.finishTask(c, parse(work.finish));
          case "report":
            return work.reportTasks(c, parse(work.report));
          case "renew":
            return work.extendTask(c, parse(work.renew));
          case "request":
            return mail.requestDomain(c, parse(mail.request));
        }
        if (!admin) throw new OpError("Workspace admin required.", 403);
        switch (action) {
          case "graph":
            return graph.setGraph(c, parse(graph.preference));
          case "configure":
            return work.configure(c, parse(work.controls));
          case "release":
            return work.returnTask(c, parse(work.release));
          case "publish":
            return kb.publish(c, parse(kb.source));
          case "revoke":
            return kb.revoke(c, parse(byId).id);
          case "quote":
            return mail.quote(c, parse(byId).id);
          case "buy":
            return mail.buy(c, parse(mail.purchase));
          case "approve":
            return mail.approveMailbox(c, parse(byId).id);
          case "provision":
            return mail.provision(c, parse(byId).id);
          case "registration":
            return mail.checkRegistration(c, parse(byId).id);
          case "dns":
            return mail.dnsRecords(c, parse(byId).id);
          case "withdraw_mailbox":
            return mail.withdrawApproval(c, parse(byId).id);
          case "reconcile_mailbox":
            return mail.reconcileInbox(c, parse(byId).id);
          case "prospects": {
            const input = parse(lookup);
            await checkResearchTarget(c, input.domain);
            return review.annotate(c, await budget.withResearchCaller(c, () => prospects(userId, input)));
          }
          case "accounts": {
            const input = parse(accountLookup);
            await checkResearchTarget(c, input.domain);
            return annotateCompanies(c, await budget.withResearchCaller(c, () => accounts(userId, input)));
          }
          case "addresses": {
            const input = parse(emailLookup);
            await checkResearchTarget(c, input.domain, input.email);
            return review.annotate(c, await budget.withResearchCaller(c, () => addresses(userId, input)));
          }
          case "run_research":
            return executeResearch(c, parse(runResearch));
          case "apply_research":
            return applyResearch(c, parse(recoverResearch));
          case "save_company":
            return saveCompany(c, parse(acceptCompany));
          case "limits":
            return budget.configureResearch(c, parse(budget.limits));
          case "reconcile":
            return budget.reconcileResearch(c, parse(budget.reconcile));
          case "accept":
            return review.accept(c, parse(review.acceptMatch));
        }
      },
      req.headers.get("traceparent"),
      2,
    );
  });
}
