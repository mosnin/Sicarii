"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import type { Reply, Act } from "./research-controls";
import type { Prepare } from "./research-lookup";
import styles from "./sales.module.css";
import ui from "./research.module.css";

const verdict = {
  valid: [
    "Accepts mail",
    "The provider reports this mailbox accepts mail. Confirm the recipient and sending permission separately.",
  ],
  invalid: [
    "Invalid address",
    "Keep this address out of outreach. Confirm a current work address before checking again.",
  ],
  catch_all: [
    "Catch-all domain",
    "This domain may accept mail for nonexistent addresses. The provider could not confirm a specific mailbox.",
  ],
  unknown: [
    "Unconfirmed",
    "The check was inconclusive. Keep the address out of outreach until it can be confirmed.",
  ],
};
export function DeliveryCheck({ value }: { value: NonNullable<Reply["verification"]> }) {
  const [heading, note] = verdict[value.status] ?? verdict.unknown;
  return (
    <div className={ui.verdict}>
      <strong>{heading}</strong>
      <span>{value.email}</span>
      <p>{note}</p>
    </div>
  );
}

export function CompanyRows({ data, act, prepare }: { data: Reply; act: Act; prepare: Prepare }) {
  const [confirm, ask] = useState(false);
  const [saved, store] = useState<string>();
  const [loading, submit] = useState(false);
  const id = data.operationId;
  const exact = data.source === "treg.companies.enrich";
  if (!data.companies?.length)
    return <p>No confirmed companies. Check the filters or enter an exact company domain.</p>;
  return (
    <>
      <p>
        {exact
          ? "Domain check. Review the company name and domain together. Saving creates a company only."
          : "Search results. Check a company by domain to review it for CRM. Each lookup has its own charge limit."}
      </p>
      <div className={styles.list}>
        {data.companies.map((company, position) => {
          const issue = data.unavailable?.find((u) => u.position === position)?.reason;
          const entityId = saved ?? data.imports?.find((i) => i.position === position)?.entityId;
          const facts = [
            company.industry,
            company.employees ? company.employees + " employees" : "",
            company.country,
          ].filter(Boolean);
          return (
            <div key={position} className={styles.item}>
              <div>
                <strong>{company.name}</strong>
                {company.domain && <p>{company.domain}</p>}
              </div>
              {facts.length > 0 && <div>{facts.join(" · ")}</div>}
              {issue ? (
                <span className={styles.meta}>{issue}</span>
              ) : (
                <div className={ui.companyAction}>
                  {entityId ? (
                    <Link className={ui.contact} href={"/crm/entity/" + encodeURIComponent(entityId)}>
                      View company
                    </Link>
                  ) : !exact ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => prepare({ task: "company", domain: company.domain })}
                    >
                      Check domain
                    </Button>
                  ) : !id || !data.reviewUntil ? (
                    <span className={styles.meta}>Review only</span>
                  ) : !confirm ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => ask(true)}>
                      Add to Companies
                    </Button>
                  ) : (
                    <>
                      <p>
                        Confirm {company.name} uses {company.domain}.
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={loading}
                        onClick={() => ask(false)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className={styles.primary}
                        variant="outline"
                        disabled={loading}
                        onClick={async () => {
                          submit(true);
                          try {
                            const result = await act(
                              "save_company",
                              { id, position, confirmed: true },
                              "Company saved. No contacts added.",
                            );
                            if (result?.entityId) {
                              store(result.entityId);
                              ask(false);
                            }
                          } finally {
                            submit(false);
                          }
                        }}
                      >
                        {loading ? "Saving..." : "Confirm and save"}
                      </Button>
                    </>
                  )}
                  {(entityId || (exact && !confirm)) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => prepare({ task: "source", domain: company.domain })}
                    >
                      Find people
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

export function ContactApproval({
  person,
  employer,
  id,
  position,
  act,
  cancel,
  onSaved,
}: {
  person: NonNullable<Reply["people"]>[number];
  employer: Reply["employer"];
  id: string;
  position: number;
  act: Act;
  cancel: () => void;
  onSaved: (id: string) => void;
}) {
  const [linked, choose] = useState(false);
  const [saving, submit] = useState(false);
  const [now, tick] = useState(() => Date.now());
  const expiry = employer ? new Date(employer.reviewUntil).getTime() : 0;
  const expired = !expiry || expiry <= now;
  useEffect(() => {
    if (!expiry) return;
    const timer = setTimeout(() => tick(Date.now()), Math.max(1, expiry - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [expiry]);
  const company = employer?.domain === person.domain ? employer : undefined;
  const save = async () => {
    if (saving || (linked && (!company || expired))) return;
    submit(true);
    try {
      const result = await act(
        "accept",
        {
          id,
          position,
          confirmed: true,
          ...(linked && company
            ? { employer: { entityId: company.entityId, requestId: company.requestId } }
            : {}),
        },
        linked
          ? "Contact linked to company. No enrollment or email sent."
          : "Contact saved. No enrollment or email sent.",
      );
      if (result?.contactId) onSaved(result.contactId);
    } finally {
      submit(false);
    }
  };
  return (
    <div className={ui.approval}>
      <p>
        Confirm {person.name} works at {person.domain}.
      </p>
      {company && (
        <div className={ui.actions}>
          <label className={ui.check}>
            <Switch
              checked={linked}
              onCheckedChange={choose}
              disabled={saving || (expired && !linked)}
              aria-label={"Link to " + company.name}
            />
            Link to {company.name}
          </label>
          <Link className={ui.contact} href={"/crm/entity/" + encodeURIComponent(company.entityId)}>
            View company
          </Link>
        </div>
      )}
      {company && expired && (
        <p role="alert">Company review expired. Save without a link or review the company again.</p>
      )}
      <div className={ui.save}>
        <Button type="button" variant="outline" size="sm" disabled={saving} onClick={cancel}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="outline"
          className={styles.primary}
          size="sm"
          disabled={saving || (linked && (!company || expired))}
          onClick={() => void save()}
        >
          {saving ? "Saving..." : linked ? "Save and link" : "Confirm and save"}
        </Button>
      </div>
    </div>
  );
}
