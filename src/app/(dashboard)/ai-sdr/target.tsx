"use client";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { usd } from "@/lib/sales/amount";
import ui from "@/components/sales/setup.module.css";
import { Check } from "./controls";
import type { Fields } from "./types";

type Numeric = {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (n: number) => void;
};
export function NumberField({ label, value, min, max, disabled, onChange }: Numeric) {
  return (
    <label className={ui.field}>
      {label}
      <Input
        type="number"
        min={min}
        max={max}
        step={1}
        disabled={disabled}
        required
        inputMode="numeric"
        value={Number.isFinite(value) ? value : ""}
        onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
      />
    </label>
  );
}

export function Target({ value: q, edit, disabled }: Fields) {
  const [domain, change] = useState(!!q.domain);
  return (
    <section className={ui.stack}>
      <div>
        <h2>Research target</h2>
        <p>Treg can research a single domain or a group of companies. Matches go to a review queue.</p>
      </div>
      <label className={ui.field}>
        Setup name
        <Input
          required
          disabled={disabled}
          value={q.name}
          minLength={2}
          maxLength={80}
          onChange={(e) => edit({ name: e.currentTarget.value })}
        />
      </label>
      <label className={ui.field}>
        Find companies by
        <select
          disabled={disabled}
          value={domain ? "domain" : "industry"}
          onChange={(e) => {
            const single = e.target.value === "domain";
            change(single);
            edit(single ? { industry: "", country: "", accounts: 1 } : { domain: "" });
          }}
        >
          <option value="industry">Industry</option>
          <option value="domain">Company domain</option>
        </select>
      </label>
      {domain ? (
        <label className={ui.field}>
          Company domain
          <Input
            disabled={disabled}
            value={q.domain}
            maxLength={253}
            placeholder="company.com"
            onChange={(e) => edit({ domain: e.currentTarget.value })}
          />
        </label>
      ) : (
        <>
          <label className={ui.field}>
            Industry
            <Input
              value={q.industry}
              disabled={disabled}
              maxLength={100}
              onChange={(e) => edit({ industry: e.currentTarget.value })}
            />
          </label>
          <div className={ui.grid}>
            <label className={ui.field}>
              Country code (optional)
              <Input
                disabled={disabled}
                placeholder="US"
                value={q.country}
                maxLength={2}
                onChange={(e) => edit({ country: e.currentTarget.value.toUpperCase() })}
              />
            </label>
            <NumberField
              label="Companies per run"
              value={q.accounts}
              min={1}
              max={10}
              disabled={disabled}
              onChange={(accounts) => edit({ accounts })}
            />
          </div>
        </>
      )}
      <div className={ui.grid}>
        <NumberField
          label="People per company"
          value={q.people}
          min={0}
          max={5}
          disabled={disabled}
          onChange={(people) => edit({ people, ...(people === 0 ? { title: "", enrich: false } : {}) })}
        />
        <NumberField
          label="Daily discovery limit"
          value={q.dailyDiscoveryLimit}
          min={0}
          max={60}
          disabled={disabled}
          onChange={(dailyDiscoveryLimit) => edit({ dailyDiscoveryLimit })}
        />
      </div>
      <p>Count companies and people together. Set people to zero for company research only.</p>
      {q.people > 0 && (
        <>
          <label className={ui.field}>
            Exact job title
            <Input
              disabled={disabled}
              value={q.title}
              maxLength={100}
              onChange={(e) => edit({ title: e.currentTarget.value })}
            />
          </label>
          <Check
            label="Enrich verified matches"
            disabled={disabled}
            checked={q.enrich}
            onChange={(enrich) => edit({ enrich })}
          />
          <p>
            Each profile is a separate lookup. Scalar checks the name, company domain and title before
            accepting a match.
          </p>
        </>
      )}
      <div className={ui.tail + " " + ui.stack}>
        <div>
          <h2>Schedule and spending</h2>
          <p>Each run needs a spending limit. One dollar equals 1,000,000 micro-USD.</p>
        </div>
        <div className={ui.grid}>
          <label className={ui.field}>
            Repeat
            <select
              disabled={disabled}
              value={q.cadence}
              onChange={(e) => {
                const cadence = e.currentTarget.value as typeof q.cadence;
                edit({
                  cadence,
                  runs:
                    cadence === "once"
                      ? 1
                      : Math.min(cadence === "weekly" ? 13 : 30, Math.max(2, q.runs || 2)),
                });
              }}
            >
              <option value="once">Once</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
            </select>
          </label>
          <NumberField
            label="Runs"
            min={q.cadence === "once" ? 1 : 2}
            max={q.cadence === "weekly" ? 13 : 30}
            disabled={disabled || q.cadence === "once"}
            value={q.runs}
            onChange={(runs) => edit({ runs })}
          />
          <NumberField
            label="Per call (micro-USD)"
            min={1}
            max={250000}
            disabled={disabled}
            value={q.maxCallMicros}
            onChange={(maxCallMicros) => edit({ maxCallMicros })}
          />
          <NumberField
            label="Per run (micro-USD)"
            min={1}
            max={20000000}
            disabled={disabled}
            value={q.maxRunMicros}
            onChange={(maxRunMicros) => edit({ maxRunMicros })}
          />
        </div>
        {q.maxCallMicros > 0 && q.maxRunMicros > 0 && (
          <p>
            At most {usd(q.maxCallMicros)} per call and {usd(q.maxRunMicros)} per run. Admetos checks the
            wallet before spending.
          </p>
        )}
      </div>
    </section>
  );
}
