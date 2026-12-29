"use client";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { SheetBody, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { micros, usd } from "@/lib/sales/amount";
import { bounds, validate, type Spec } from "@/lib/sales/plans/spec";
import type { Mutate } from "./plan-model";
import ui from "./plans.module.css";

export function NewPlan({ mutate, busy }: { mutate: Mutate; busy: boolean }) {
  const [source, setSource] = useState("company");
  const [accounts, setAccounts] = useState("3");
  const [people, setPeople] = useState("0");
  const [enrich, setEnrich] = useState(true);
  const [cadence, setCadence] = useState<Spec["cadence"]>("once");
  const [runs, setRuns] = useState("1");
  const [perCall, setCall] = useState("0.001");
  const [perRun, setRun] = useState("0.005");
  const [problem, fail] = useState("");
  const attempt = useRef<{ key: string; spec: string } | null>(null);
  const domain = source === "company";
  const findPeople = Number(people) > 0;
  const maxCallMicros = micros(perCall, 250000);
  const maxRunMicros = micros(perRun, 20000000);
  const maxRuns = cadence === "weekly" ? 13 : 30;
  const limits = {
    accounts: domain ? 1 : Number(accounts),
    people: Number(people),
    enrich: findPeople && enrich,
    cadence,
    runs: cadence === "once" ? 1 : Number(runs),
    maxCallMicros: maxCallMicros ?? 0,
    maxRunMicros: maxRunMicros ?? 0,
  };
  const cost = bounds({ ...limits, name: "", domain: domain ? "selected" : undefined });
  const amountsValid = maxCallMicros && maxRunMicros && maxCallMicros <= maxRunMicros;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    fail("");
    const form = new FormData(e.currentTarget);
    try {
      if (!amountsValid)
        throw new Error(
          "Enter a positive per-lookup limit up to $0.25 and a run budget up to $20 that covers it. Use up to six decimal places.",
        );
      const country = String(form.get("country") ?? "").trim();
      const spec = validate({
        ...limits,
        name: form.get("name"),
        ...(domain
          ? { domain: form.get("domain") }
          : { industry: form.get("industry"), ...(country ? { country } : {}) }),
        ...(findPeople ? { title: form.get("title") } : {}),
      });
      const encoded = JSON.stringify(spec);
      if (attempt.current?.spec !== encoded) attempt.current = { key: crypto.randomUUID(), spec: encoded };
      await mutate("propose", { ...spec, key: attempt.current.key });
    } catch (error) {
      fail(error instanceof Error ? error.message : "Could not submit the proposal.");
    }
  }
  return (
    <>
      <SheetHeader>
        <SheetTitle>New research plan</SheetTitle>
        <SheetDescription>
          Create a proposal for an admin to review. No money is reserved yet.
        </SheetDescription>
      </SheetHeader>
      <SheetBody className={ui.body}>
        <form onSubmit={submit} className={ui.form}>
          <label>
            Plan name
            <Input name="name" required minLength={2} maxLength={80} placeholder="Robotics directors" />
          </label>
          <div className={ui.block}>
            <h3>Target</h3>
            <label>
              Find companies by
              <select value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="company">Company domain</option>
                <option value="industry">Industry</option>
              </select>
            </label>
            {domain ? (
              <label>
                Company domain
                <Input
                  key="host"
                  name="domain"
                  type="text"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  required
                  maxLength={253}
                  placeholder="company.com"
                />
              </label>
            ) : (
              <>
                <label>
                  Exact industry
                  <Input
                    key="industry"
                    name="industry"
                    required
                    minLength={2}
                    maxLength={100}
                    placeholder="Robotics"
                  />
                </label>
                <div className={ui.pair}>
                  <label>
                    Country code (optional)
                    <Input
                      name="country"
                      minLength={2}
                      maxLength={2}
                      pattern="[a-zA-Z]{2}"
                      placeholder="US"
                    />
                  </label>
                  <label>
                    Companies per run
                    <Input
                      type="number"
                      min={1}
                      max={10}
                      step={1}
                      required
                      value={accounts}
                      onChange={(e) => setAccounts(e.target.value)}
                    />
                  </label>
                </div>
              </>
            )}
            <label>
              People per company
              <select value={people} onChange={(e) => setPeople(e.target.value)}>
                <option value="0">Companies only</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    Up to {n}
                  </option>
                ))}
              </select>
            </label>
            {findPeople && (
              <>
                <label>
                  Exact job title
                  <Input required name="title" minLength={2} maxLength={100} placeholder="Director" />
                </label>
                <div className={ui.check}>
                  <Checkbox
                    ids={{ hiddenInput: "enrich-profiles", label: "enrich-label" }}
                    aria-labelledby="enrich-label"
                    checked={enrich}
                    onCheckedChange={(e) => setEnrich(e.checked === true)}
                  />
                  <label htmlFor="enrich-profiles" id="enrich-label">
                    Enrich matched profiles
                  </label>
                </div>
                <p>Each enrichment is a separate lookup. Scalar checks the name, company domain and title.</p>
              </>
            )}
          </div>
          <div className={ui.block}>
            <h3>Schedule and budget</h3>
            <div className={ui.pair}>
              <label>
                Frequency
                <select
                  value={cadence}
                  onChange={(e) => {
                    const next = e.target.value as Spec["cadence"];
                    setCadence(next);
                    setRuns(
                      next === "once"
                        ? "1"
                        : String(Math.min(next === "weekly" ? 13 : 30, Number(runs) > 1 ? Number(runs) : 3)),
                    );
                  }}
                >
                  <option value="once">Once</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                </select>
              </label>
              <label>
                Number of runs
                <Input
                  type="number"
                  min={cadence === "once" ? 1 : 2}
                  max={maxRuns}
                  step={1}
                  required
                  value={runs}
                  disabled={cadence === "once"}
                  onChange={(e) => setRuns(e.target.value)}
                />
              </label>
              <label>
                Per lookup (USD)
                <Input
                  inputMode="decimal"
                  required
                  value={perCall}
                  onChange={(e) => setCall(e.target.value)}
                />
              </label>
              <label>
                Per run (USD)
                <Input inputMode="decimal" required value={perRun} onChange={(e) => setRun(e.target.value)} />
              </label>
            </div>
            <p aria-live="polite">
              {amountsValid &&
              Number.isSafeInteger(cost.steps) &&
              cost.steps > 0 &&
              cost.lifetimeMicros > 0 &&
              Number.isSafeInteger(cost.lifetimeMicros) &&
              cost.steps <= 71 &&
              limits.runs <= maxRuns ? (
                <>
                  Up to {cost.steps} {cost.steps === 1 ? "lookup" : "lookups"} per run at a maximum of{" "}
                  {usd(cost.maxMicros)} per run. <strong>{usd(cost.lifetimeMicros)} total</strong>.
                </>
              ) : (
                "Check the spending limits and run count."
              )}
            </p>
          </div>
          {problem && <p role="alert">{problem}</p>}
          <div className={ui.actions}>
            <Button type="submit" aria-busy={busy}>
              {busy ? "Creating proposal" : "Create proposal"}
            </Button>
          </div>
        </form>
      </SheetBody>
    </>
  );
}
