"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { committeeRoles, type CommitteeMember } from "@/lib/committee-roles";

type Person = { id: string; name: string | null; company: string | null };
type Snapshot = { revision: number; createdAt: string; members: CommitteeMember[] };
type Committee = { people: Person[]; history: Snapshot[]; committeeRevision: number; more: boolean };
type Props = { pipelineId: string; entryId: string; contactId: string; onCreated: () => Promise<void> };
const select = "h-8 w-full rounded-lg border border-border bg-background px-2 text-sm focus:border-primary";
const title = (person: Person) => [person.name, person.company].filter(Boolean).join(" · ") || "Unnamed";
const json = (method: string, body: unknown) => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await workspaceFetch(url, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Refresh and retry.");
  return data;
}

export function OpportunityCommittee({ pipelineId, entryId, contactId, onCreated }: Props) {
  const [data, setData] = useState<Committee | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [members, setMembers] = useState<CommitteeMember[]>([]);
  const [person, setPerson] = useState(contactId);
  const [role, setRole] = useState<CommitteeMember["role"]>("champion");
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const url = "/api/opportunities/" + encodeURIComponent(entryId) + "/committee";
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setStatus("");
    try { await action(); }
    catch (e) { setStatus(e instanceof Error ? e.message : "Refresh and retry."); }
    finally { setBusy(false); }
  }
  async function load() {
    const value = await request<Committee>(url);
    setData(value);
    setMembers(value.history[0]?.members ?? []);
    setPeople(value.people);
    setPerson(contactId);
  }
  async function search() {
    const result = await request<{ contacts: Person[] }>("/api/contacts?q=" + encodeURIComponent(query.trim()));
    const matches = result.contacts.slice(0, 20);
    if (!matches.length) return setStatus("No matching people.");
    setPeople([...new Map([...people, ...matches].map(p => [p.id, p])).values()]);
    setPerson(matches[0].id);
  }
  async function save() {
    if (!data) return;
    await request(url, json("PUT", { members, expectedRevision: data.committeeRevision }));
    await load();
    setStatus("Committee saved.");
  }
  async function create() {
    const retry = key || crypto.randomUUID();
    setKey(retry);
    await request("/api/pipelines/" + encodeURIComponent(pipelineId) + "/opportunities",
      json("POST", { contactId, key: retry, name: name.trim() }));
    await onCreated();
    setName("");
    setKey("");
    setStatus("Purchase added to New.");
  }
  function description(member: CommitteeMember) {
    const p = people.find(item => item.id === member.contactId);
    return (p ? title(p) : "Unavailable person") + " · " + member.role.replaceAll("_", " ");
  }
  return <div className="mt-2 space-y-2 text-sm">
    <Button type="button" variant="outline" size="sm" disabled={busy} aria-expanded={!!data}
      onClick={() => data ? (setData(null), setStatus("")) : void run(load)}>
      {data ? "Close people" : "People and purchases"}
    </Button>
    {data && <fieldset disabled={busy} className="min-w-0 space-y-2">
      <legend className="font-medium">Buying committee</legend>
      {members.map((member, i) => <div key={member.contactId + member.role} className="space-y-1">
        <p>{description(member)}</p>
        <Button size="sm" variant="outline" onClick={() => setMembers(members.filter((_, n) => n !== i))}>Remove role</Button>
      </div>)}
      <Input aria-label="Find a contact" placeholder="Name or company" value={query} onChange={e => setQuery(e.target.value)} />
      <Button size="sm" variant="outline" disabled={!query.trim()} onClick={() => run(search)}>Find contact</Button>
      <select aria-label="Person" className={select} value={person} onChange={e => setPerson(e.target.value)}>
        {people.map(p => <option key={p.id} value={p.id}>{title(p)}{p.id === contactId ? " (primary)" : ""}</option>)}
      </select>
      <select aria-label="Role" className={select} value={role} onChange={e => setRole(e.target.value as CommitteeMember["role"])}>
        {committeeRoles.map(r => <option key={r} value={r}>{r.replaceAll("_", " ")}</option>)}
      </select>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" disabled={members.length >= 20 || members.some(m => m.contactId === person && m.role === role)}
          onClick={() => setMembers([...members, { contactId: person, role }])}>Add role</Button>
        <Button size="sm" onClick={() => run(save)}>Save people</Button>
        <Button size="sm" variant="outline" onClick={() => run(load)}>Refresh</Button>
      </div>
      {!!data.history.length && <details><summary>Role history</summary>
        {data.history.map(h => <p key={h.revision} className="mt-1 text-xs text-muted-foreground">
          {new Date(h.createdAt).toLocaleDateString()} · {h.members.map(description).join(", ") || "Roles cleared"}
        </p>)}
        {data.more && <p>Showing the last 20 revisions.</p>}
      </details>}
      <p className="font-medium">Another purchase for this buyer</p>
      <Input aria-label="Purchase name" value={name} maxLength={120} placeholder="Purchase name" onChange={e => { setName(e.target.value); setKey(""); }} />
      <Button size="sm" variant="outline" disabled={!name.trim()} onClick={() => run(create)}>Create purchase</Button>
    </fieldset>}
    {status && <p role="status" className="text-xs text-muted-foreground">{status}</p>}
  </div>;
}
