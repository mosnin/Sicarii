"use client";

/**
 * Inbound > Leads. Form submissions Scalar read out of notification mail
 * (Typeform, Tally, Webflow...) plus leads added by hand. Each one is a
 * contact already; when Scalar drafted a first answer it waits in the Outbox
 * for a person to approve. Here a person marks a lead answered or dismissed.
 */

import { useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Add, ArrowUpRight, Checkmark, Dismiss, MailInbox, SpinnerArc } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api, ErrorLine, Field, FilterChips, Panel, timeAgo } from "./inbound-shared";

export type LeadItem = {
  id: string;
  contactId: string | null;
  formTool: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  message: string | null;
  status: string;
  createdAt: string;
  draftId: string | null;
};

type Filter = "new" | "answered" | "dismissed" | "all";

const STATUS_BADGE: Record<string, { label: string; variant: "primary" | "success" | "secondary" }> = {
  new: { label: "New", variant: "primary" },
  answered: { label: "Answered", variant: "success" },
  dismissed: { label: "Dismissed", variant: "secondary" },
};

export function InboundLeads({ initialLeads }: { initialLeads: LeadItem[] }) {
  const router = useRouter();
  const [leads, setLeads] = useState(initialLeads);
  const [filter, setFilter] = useState<Filter>("new");
  const [adding, setAdding] = useState(false);

  const counts = useMemo(() => {
    const c = { new: 0, answered: 0, dismissed: 0, all: leads.length };
    for (const l of leads) if (l.status in c) c[l.status as "new"]++;
    return c;
  }, [leads]);
  const shown = filter === "all" ? leads : leads.filter((l) => l.status === filter);

  return (
    <Panel
      title="Form leads"
      meta={
        <Button size="sm" onClick={() => setAdding(true)}>
          <Add className="size-4" /> Add lead
        </Button>
      }
    >
      <div className="border-b border-border px-3 py-2">
        <FilterChips
          label="Lead status"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "new", label: "New", count: counts.new },
            { value: "answered", label: "Answered", count: counts.answered },
            { value: "dismissed", label: "Dismissed", count: counts.dismissed },
            { value: "all", label: "All", count: counts.all },
          ]}
        />
      </div>

      {leads.length === 0 ? (
        <EmptyState
          icon={MailInbox}
          title="No form leads yet"
          description="When a form tool emails one of your connected inboxes, Scalar turns it into a lead and drafts a first answer for you to approve. You can also add one by hand."
          action={
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              <Add className="size-4" /> Add lead
            </Button>
          }
        />
      ) : shown.length === 0 ? (
        <p className="px-3 py-6 text-center text-sm text-fg-tertiary">Nothing {filter === "all" ? "here" : filter} right now.</p>
      ) : (
        <ul className="divide-y divide-border">
          {shown.map((l) => (
            <LeadRow
              key={l.id}
              lead={l}
              onChanged={(next) => setLeads((prev) => prev.map((p) => (p.id === next.id ? { ...p, status: next.status } : p)))}
            />
          ))}
        </ul>
      )}

      <AddLeadDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={(lead) => {
          setLeads((prev) => [lead, ...prev]);
          setFilter("new");
          router.refresh();
        }}
      />
    </Panel>
  );
}

function LeadRow({ lead, onChanged }: { lead: LeadItem; onChanged: (l: { id: string; status: string }) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const badge = STATUS_BADGE[lead.status] ?? { label: lead.status, variant: "secondary" as const };
  const who = lead.name || lead.email || lead.phone || "Unnamed lead";

  async function setStatus(status: "new" | "answered" | "dismissed") {
    setBusy(status);
    setError(null);
    try {
      const d = await api<{ lead: { id: string; status: string } }>(`/api/outreach/leads/${lead.id}`, { method: "PATCH", json: { status } });
      onChanged(d.lead);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="px-3 py-2.5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {lead.contactId ? (
              <Link href={`/crm/${lead.contactId}`} className="truncate text-sm font-medium text-foreground hover:underline">
                {who}
              </Link>
            ) : (
              <span className="truncate text-sm font-medium text-foreground">{who}</span>
            )}
            <Badge variant={badge.variant}>{badge.label}</Badge>
            <Badge variant="outline">{lead.formTool === "manual" ? "Added by hand" : (lead.formTool ?? "Form")}</Badge>
          </div>
          <p className="mt-0.5 truncate text-xs text-fg-tertiary">
            {[lead.email, lead.company, lead.phone].filter(Boolean).join(" · ") || "No contact details"} · {timeAgo(lead.createdAt)}
          </p>
          {lead.email && !lead.contactId && <p className="mt-1 text-xs text-fg-secondary">Check the name, company and address. No contact was linked.</p>}
          {lead.message ? <p className="mt-1 line-clamp-2 text-sm text-fg-secondary">{lead.message}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          {lead.draftId ? (
            <Button size="sm" variant="outline" asChild>
              <Link href={`/outbox?focus=${lead.draftId}`}>
                View message <ArrowUpRight className="size-4" />
              </Link>
            </Button>
          ) : null}
          {lead.status === "new" ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setStatus("dismissed")} disabled={!!busy}>
                {busy === "dismissed" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Dismiss className="size-4" />}
                Dismiss
              </Button>
              <Button size="sm" variant="outline" onClick={() => setStatus("answered")} disabled={!!busy}>
                {busy === "answered" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : <Checkmark className="size-4" />}
                Mark answered
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setStatus("new")} disabled={!!busy}>
              {busy === "new" ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
              Move back to new
            </Button>
          )}
        </div>
      </div>
      {error ? <div className="mt-1.5"><ErrorLine message={error} /></div> : null}
    </li>
  );
}

function AddLeadDialog({
  open,
  onOpenChange,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: (lead: LeadItem) => void;
}) {
  const [form, setForm] = useState({ name: "", email: "", phone: "", company: "", message: "" });
  const [draft, setDraft] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: keyof typeof form) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim() !== ""));
      const d = await api<{ lead: Omit<LeadItem, "draftId">; draftId: string | null }>("/api/outreach/leads", {
        method: "POST",
        json: { ...payload, draft },
      });
      onAdded({ ...d.lead, createdAt: String(d.lead.createdAt), draftId: d.draftId });
      setForm({ name: "", email: "", phone: "", company: "", message: "" });
      onOpenChange(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const empty = !form.name.trim() && !form.email.trim() && !form.phone.trim();

  return (
    <Dialog open={open} onOpenChange={(d) => onOpenChange(d.open)}>
      <DialogContent size="sm">
        <form onSubmit={submit} className="flex min-h-0 flex-col">
          <DialogHeader title="Add a lead" description="Enter a name, email or phone. Scalar links a contact only when the email identifies one person." />
          <DialogBody className="space-y-3">
            <Field label="Name">
              <Input value={form.name} onChange={set("name")} maxLength={200} autoFocus />
            </Field>
            <Field label="Email">
              <Input type="email" value={form.email} onChange={set("email")} maxLength={320} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Phone">
                <Input value={form.phone} onChange={set("phone")} maxLength={50} />
              </Field>
              <Field label="Company">
                <Input value={form.company} onChange={set("company")} maxLength={200} />
              </Field>
            </div>
            <Field label="What they asked">
              <Textarea value={form.message} onChange={set("message")} rows={3} maxLength={5000} />
            </Field>
            <div className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2">
              <div>
                <p className="text-sm font-medium text-foreground">Draft a first email</p>
                <p className="text-xs text-fg-tertiary">Uses credits. First outreach waits for review in the Outbox. You need an email and a valid reason to contact them.</p>
              </div>
              <Switch checked={draft} onCheckedChange={setDraft} aria-label="Draft a first email" />
            </div>
            <ErrorLine message={error} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || empty}>
              {busy ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
              Add lead
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
