"use client";
import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { estimate, maxPlanned, type Scenario } from "@/lib/sales/outcomes/distribution";
import type { Report } from "@/lib/sales/outcomes/report";
import { amount, bounds, chance, names } from "./format";
import s from "./outcomes.module.css";

type Plan = Scenario & { basis: string };

function Results({ report: r, plan }: { report: Report; plan: Scenario }) {
  const result = estimate({ wins: r.wins, mature: r.mature, unresolved: r.unknown }, plan)?.forecast;
  if (!result) return null;
  const { minimum: low, maximum: up } = result;
  const high = up ?? low;
  return (
    <div className={s.results} role="status">
      <div>
        <small>Chance of at least {amount(plan.goal)}</small>
        <strong>{bounds(low.atLeastGoal, high.atLeastGoal, chance)}</strong>
      </div>
      <div>
        <small>Central 90% count range</small>
        <strong>{bounds(low.low, high.high, amount)}</strong>
      </div>
      <div>
        <small>Median</small>
        <strong>{bounds(low.median, high.median, amount)}</strong>
      </div>
      <div>
        <small>Average</small>
        <strong>{bounds(low.mean, high.mean, amount)}</strong>
      </div>
      <p className={s.note}>
        {names[r.endpoint]} within {r.horizonDays} {r.horizonDays === 1 ? "day" : "days"} of{" "}
        {amount(plan.planned)} comparable first sends.
        {up ? " The limits include both possible extremes for unresolved outcomes." : ""} Shared recipients or
        changing conditions can make this range too narrow.
      </p>
    </div>
  );
}
export function ScenarioForm({ report: r }: { report: Report }) {
  const [plan, setPlan] = useState<Plan>();
  const [size, setSize] = useState("");
  const [goal, setGoal] = useState("");
  const [confirmed, confirm] = useState(false);
  const valid =
    Number.isInteger(+size) &&
    Number(size) > 0 &&
    +size <= maxPlanned &&
    Number.isInteger(+goal) &&
    +goal > 0 &&
    +goal <= +size;
  const basis = JSON.stringify([r.mature, r.wins, r.unknown]);
  const available = !!r.statistics;
  return (
    <section className={s.panel} aria-labelledby="plan-title">
      <div className={s.header}>
        <h2 id="plan-title">Plan a scenario</h2>
        <small>Calculation only</small>
      </div>
      {available ? (
        <form
          className={s.stack}
          onChange={() => setPlan(undefined)}
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && confirmed) setPlan({ planned: Number(size), goal: Number(goal), basis });
          }}
        >
          <div className={s.inputs}>
            <label>
              <span>Eligible {r.unit === "company" ? "companies" : "recipients"}</span>
              <Input
                value={size}
                onChange={(e) => setSize(e.target.value)}
                placeholder="1 to 50,000"
                type="number"
                required
                step={1}
                min={1}
                max={maxPlanned}
                inputMode="numeric"
              />
            </label>
            <label>
              <span>{r.endpoint === "optOut" ? "Opt-out threshold" : "Target count"}</span>
              <Input
                type="number"
                step={1}
                min={1}
                max={+size || maxPlanned}
                required
                inputMode="numeric"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="At least"
              />
            </label>
          </div>
          {size && goal && !valid && (
            <p role="alert" className={s.error}>
              Enter whole counts, up to 50,000. The threshold cannot exceed the audience.
            </p>
          )}
          <div className={s.check}>
            <Checkbox
              ids={{ hiddenInput: "comparable", label: "comparable-label" }}
              checked={confirmed}
              onCheckedChange={({ checked }) => {
                confirm(checked === true);
                setPlan(undefined);
              }}
              required
            />
            <label htmlFor="comparable" id="comparable-label">
              These are comparable audiences with the same sender and follow-up rules, no overlap and no test
              sends.
            </label>
          </div>
          <div className={s.actions}>
            <Button type="submit" size="sm" disabled={!valid || !confirmed}>
              Calculate
            </Button>
            {plan && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setPlan(undefined);
                  setSize("");
                  setGoal("");
                  confirm(false);
                }}
              >
                Clear
              </Button>
            )}
            <small>No email or spend</small>
          </div>
          {plan && plan.basis === basis ? (
            <Results report={r} plan={plan} />
          ) : plan ? (
            <p role="status">Outcomes changed. Check the new counts before recalculating.</p>
          ) : null}
        </form>
      ) : (
        <p className={s.note}>
          {r.state === "waiting"
            ? "Wait for the first observation period to end."
            : "A projection needs mature sends and a continuous period of inbox evidence."}
        </p>
      )}
    </section>
  );
}
