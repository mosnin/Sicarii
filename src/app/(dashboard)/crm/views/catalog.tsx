"use client";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  titles,
  valueTypes,
  type Kind,
  type CatalogItem,
  type ValueType,
  type Option,
  type Snapshot,
} from "@/lib/sales/records/contract";
import { checkDefinition } from "@/lib/sales/records/normalize";
import { useData, useWrite, readable, type Session, type Catalog } from "./client";
import { Contents, Problem } from "./panel";
import ui from "./views.module.css";

type Props = {
  session: Session;
  catalog: Catalog;
  kind: Kind;
  done: (msg: string, field?: CatalogItem) => void;
};
function suggest(label: string) {
  const key = label
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (/^[0-9]/.test(key) ? "field_" + key : key).slice(0, 48);
}
export function Fields({ session, catalog, kind, done }: Props) {
  const [choice, pick] = useState<CatalogItem | "new" | null>(null);
  const [search, filter] = useState("");
  if (choice)
    return (
      <DefinitionEditor
        key={choice === "new" ? "new" : choice.fieldId}
        session={session}
        kind={kind}
        field={choice === "new" ? undefined : choice}
        done={done}
        back={() => pick(null)}
      />
    );
  const all = [...catalog.values()].filter((f) =>
    (f.key + " " + f.label).toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <Contents title="Custom fields" subtitle={kind === "company" ? "Company records" : "Contact records"}>
      <div className={ui.inline} data-transient="">
        <Input
          className="min-w-28 flex-1"
          type="search"
          aria-label="Find a field"
          placeholder="Find by label or key"
          value={search}
          onChange={(e) => filter(e.target.value)}
        />
        {session.admin && (
          <Button size="sm" onClick={() => pick("new")}>
            New field
          </Button>
        )}
      </div>
      {!session.admin && (
        <p>
          Admins can change field definitions. Anyone with record editing access can update an active value.
        </p>
      )}
      {!all.length && <p>{search ? "No fields match this search." : "No custom fields yet."}</p>}
      {[false, true].map((archived) => {
        const items = all.filter((f) => f.archived === archived);
        return !items.length ? null : (
          <section key={String(archived)} className={ui.section}>
            <h3>
              {archived ? "Archived" : "Active"} · {items.length}
            </h3>
            <ul className={ui.list}>
              {items.map((f) => (
                <li key={f.fieldId}>
                  <div className={ui.apart}>
                    <div className={ui.summary}>
                      <strong>{f.label}</strong>
                      <small>
                        {f.key} · {titles[f.valueType]} · Revision {f.revision}
                      </small>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={"Manage " + f.label}
                      onClick={() => pick(f)}
                    >
                      {session.admin && !archived ? "Edit" : "View"}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </Contents>
  );
}

function DefinitionEditor({
  session,
  kind,
  field,
  back,
  done,
}: Omit<Props, "catalog"> & { field?: CatalogItem; back: () => void }) {
  const [label, setLabel] = useState(field?.label ?? "");
  const [key, setKey] = useState<string | undefined>(field?.key);
  const [valueType, setType] = useState<ValueType>(field?.valueType ?? "TEXT");
  const [description, setDescription] = useState(field?.description ?? "");
  const [options, setOptions] = useState<Option[]>(field?.options ?? []);
  const [confirm, ask] = useState(false);
  const { busy, submit, error, setError } = useWrite(session);
  const locked = !!field?.archived || !session.admin;
  const currentKey = key ?? suggest(label);
  const set = (index: number, patch: Partial<Option>) =>
    setOptions(options.map((o, i) => (i === index ? { ...o, ...patch } : o)));
  function arrange(from: number, to?: number) {
    const next = [...options];
    const [item] = next.splice(from, 1);
    if (to !== undefined) next.splice(to, 0, item);
    setOptions(next.map((o, rank) => ({ ...o, rank })));
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (locked || busy) return;
    setError("");
    const meta = {
      label: label.trim(),
      description: description.trim() || null,
      options: valueType === "SINGLE_SELECT" ? options.map((o) => ({ ...o, label: o.label.trim() })) : [],
    };
    const draft = {
      ...meta,
      key: currentKey,
      valueType,
      recordKind: kind,
      fieldId: field?.fieldId ?? "",
      revision: (field?.revision ?? 0) + 1,
      archived: false,
    };
    try {
      checkDefinition(draft, field);
    } catch (e) {
      setError(readable(e));
      return;
    }
    const response = field
      ? await submit("fields/" + field.fieldId, "PATCH", {
          schemaVersion: 1,
          definitionRevision: field.revision,
          ...meta,
        })
      : await submit("fields", "POST", {
          schemaVersion: 1,
          recordKind: kind,
          key: currentKey,
          valueType,
          ...meta,
        });
    if (response?.id)
      done(field ? "Field updated. Check views that use the previous version." : "Field created.", {
        ...draft,
        fieldId: response.id,
      });
  }
  async function archive() {
    if (!field || !session.admin) return;
    if (!confirm) {
      ask(true);
      return;
    }
    const response = await submit("fields/" + field.fieldId, field.archived ? "PATCH" : "DELETE", {
      schemaVersion: 1,
      definitionRevision: field.revision,
      ...(field.archived && { archived: false }),
    });
    if (response)
      done(field.archived ? "Field restored." : "Field archived. Existing values stay in history.", {
        ...field,
        revision: field.revision + 1,
        archived: !field.archived,
      });
  }
  return (
    <Contents
      title={field?.label ?? "New field"}
      subtitle={
        field
          ? (field.archived ? "Archived" : "Active") + " · Revision " + field.revision
          : kind === "contact"
            ? "Available on contacts in this workspace"
            : "Available on companies in this workspace"
      }
    >
      <div className={ui.inline}>
        <Button variant="outline" size="sm" disabled={busy} onClick={back}>
          All fields
        </Button>
      </div>
      <form onSubmit={save}>
        <fieldset disabled={busy} aria-busy={busy} className={ui.stack}>
          <fieldset className={ui.stack} disabled={locked || confirm}>
            <label>
              Field label
              <Input
                required
                value={label}
                maxLength={72}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Annual budget"
              />
            </label>
            <label>
              Key
              <Input
                disabled={!!field}
                value={currentKey}
                required
                autoCapitalize="none"
                spellCheck={false}
                maxLength={48}
                pattern="[a-z][a-z0-9_]*"
                title="Start with a lowercase letter. Use letters, numbers and underscores."
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            <label>
              Type
              <select
                disabled={!!field}
                value={valueType}
                onChange={(e) => setType(e.target.value as ValueType)}
              >
                {valueTypes.map((type) => (
                  <option key={type} value={type}>
                    {titles[type]}
                  </option>
                ))}
              </select>
            </label>
            {!field && <p>The key and type are fixed after creation. Use the key as your CSV header.</p>}
            <label>
              Description (optional)
              <Textarea
                value={description}
                maxLength={360}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            {valueType === "SINGLE_SELECT" && (
              <section className={ui.section}>
                <h3>Options in sort order</h3>
                {options.map((opt, i) => (
                  <div key={opt.id} className={ui.stack}>
                    <label>
                      Option {i + 1}
                      {opt.archived ? " (archived)" : ""}
                      <Input
                        required
                        maxLength={60}
                        value={opt.label}
                        onChange={(e) => set(i, { label: e.target.value })}
                      />
                    </label>
                    {!locked && (
                      <div className={ui.inline}>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!i}
                          onClick={() => arrange(i, i - 1)}
                        >
                          Up
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={i === options.length - 1}
                          onClick={() => arrange(i, i + 1)}
                        >
                          Down
                        </Button>
                        {field?.options.some((o) => o.id === opt.id) ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => set(i, { archived: !opt.archived })}
                          >
                            {opt.archived ? "Restore" : "Archive"}
                          </Button>
                        ) : (
                          <Button type="button" variant="ghost" size="sm" onClick={() => arrange(i)}>
                            Remove
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                {!locked && (
                  <div className={ui.inline}>
                    <Button
                      variant="outline"
                      type="button"
                      size="sm"
                      disabled={options.length >= 50}
                      onClick={() =>
                        setOptions([
                          ...options,
                          { id: crypto.randomUUID(), label: "", archived: false, rank: options.length },
                        ])
                      }
                    >
                      Add option
                    </Button>
                  </div>
                )}
              </section>
            )}
          </fieldset>
          <Problem text={error} />
          {confirm && field && (
            <p>
              {field.archived
                ? "Restoring creates another revision. Review any saved views that refer to earlier definitions."
                : "This hides the field and stops queries that use it. All values and history will remain available after restoration."}
            </p>
          )}
          {session.admin && (
            <div className={ui.inline}>
              {!locked && !confirm && (
                <Button size="sm" type="submit">
                  {field ? "Save definition" : "Create field"}
                </Button>
              )}
              {field && (
                <Button
                  type="button"
                  variant={confirm && !field.archived ? "destructive" : "outline"}
                  size="sm"
                  onClick={archive}
                >
                  {confirm ? "Confirm changes" : field.archived ? "Restore field" : "Archive field"}
                </Button>
              )}
              {confirm && (
                <Button type="button" variant="ghost" size="sm" onClick={() => ask(false)}>
                  Cancel
                </Button>
              )}
            </div>
          )}
        </fieldset>
      </form>
      {field && <Revisions session={session} fieldId={field.fieldId} />}
    </Contents>
  );
}

function Revisions({ session, fieldId }: { session: Session; fieldId: string }) {
  const [steps, page] = useState<number[]>([]);
  const { value, error } = useData<{ items: (Snapshot & { author: string })[]; next?: number }>(
    session,
    "fields/" + fieldId + (steps.length ? "?before=" + steps.at(-1) : ""),
  );
  return (
    <section className={ui.section}>
      <h3>Definition history</h3>
      <Problem text={error} />
      <ul className={ui.list}>
        {value?.items.map((s) => (
          <li key={s.revision}>
            <strong>
              {s.label} · Revision {s.revision}
              {s.archived ? " · Archived" : ""}
            </strong>
            <small>
              {s.author} · {new Date(s.createdAt).toLocaleString()}
            </small>
            {!!s.description && <p>{s.description}</p>}
            {!!s.options.length && (
              <p>{s.options.map((o) => o.label + (o.archived ? " (archived)" : "")).join(", ")}</p>
            )}
          </li>
        ))}
      </ul>
      <div className={ui.inline}>
        {steps.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => page(steps.slice(0, -1))}>
            Newer
          </Button>
        )}
        {value?.next && (
          <Button size="sm" variant="outline" onClick={() => page([...steps, value.next!])}>
            Older
          </Button>
        )}
      </div>
    </section>
  );
}
