"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import {
  NumberInput,
  NumberInputGroup,
  NumberInputInput,
  NumberInputIncrement,
  NumberInputDecrement,
} from "@/components/ui/number-input";
import { decimal, micros, usd } from "@/lib/sales/amount";
import type { Act, Reply } from "./research-controls";
import styles from "./sales.module.css";
import ui from "./research.module.css";

export type ResearchSeed = {
  task: "source" | "enrich" | "accounts" | "company" | "find" | "verify";
  domain?: string;
  name?: string;
  email?: string;
};
export type Prepare = (seed: ResearchSeed) => void;

function ResultLimit() {
  return (
    <div className={ui.limit}>
      <label htmlFor="treg-limit">Result limit</label>
      <NumberInput
        size="sm"
        min={1}
        max={20}
        step={1}
        defaultValue="10"
        name="limit"
        required
        ids={{ input: "treg-limit" }}
        allowMouseWheel={false}
      >
        <NumberInputGroup>
          <NumberInputDecrement aria-label="Fewer results">-</NumberInputDecrement>
          <NumberInputInput aria-label="Result limit" inputMode="numeric" />
          <NumberInputIncrement aria-label="More results">+</NumberInputIncrement>
        </NumberInputGroup>
      </NumberInput>
    </div>
  );
}

function CompanyFilters({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
  return (
    <Collapsible open={open} onOpenChange={(e) => setOpen(e.open)} className={ui.options} unmountOnExit>
      <CollapsibleTrigger type="button">
        {open ? "Clear extra filters" : "More company filters"}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={ui.filters}>
          <label>
            Technology
            <Input
              name="technology"
              autoComplete="off"
              minLength={2}
              maxLength={120}
              placeholder="PostgreSQL"
            />
          </label>
          <label>
            Company name
            <Input name="companyName" minLength={2} maxLength={120} placeholder="Exact name" />
          </label>
          <label>
            Company domain
            <Input name="domain" maxLength={253} autoCapitalize="none" placeholder="example.com" />
          </label>
          <label>
            Employees, min
            <Input name="min" type="number" min={1} max={100000000} placeholder="Any" />
          </label>
          <label>
            Employees, max
            <Input name="max" type="number" min={1} max={100000000} placeholder="Any" />
          </label>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function Lookup({
  act,
  maxCallMicros,
  available,
  cache,
  remaining,
  onResult,
  seed,
  prepare,
}: {
  act: Act;
  maxCallMicros: number;
  available: boolean;
  cache: boolean;
  remaining: number | null;
  onResult: (r: Reply) => void;
  seed: ResearchSeed;
  prepare: Prepare;
}) {
  const task = seed.task;
  const source = task === "source" || task === "accounts";
  const [advanced, setAdvanced] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const key = useRef("");
  const max = Math.min(maxCallMicros, remaining ?? 250000);
  const [input, setInput] = useState<string>();
  const price = input ?? decimal(Math.min(10000, max));
  const ceiling = micros(price, 250000);
  const invalid = !ceiling || ceiling > max;
  const [loading, setLoading] = useState(false);
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    const fields = new FormData(event.currentTarget);
    const read = (name: string) => String(fields.get(name) ?? "").trim();
    if (invalid) return setError("Choose a positive amount within the available limit.");
    if ((task === "enrich" || task === "find") && !read("name").includes(" "))
      return setError("Enter the full name and current employer.");
    const limit = Number(read("limit"));
    if (source && (!Number.isInteger(limit) || limit < 1 || limit > 20))
      return setError("Request 1 to 20 results.");
    const domain = read("domain").toLowerCase();
    let action: string, query: object;
    if (task === "accounts") {
      if (!read("industry") && !read("country") && !(advanced && (read("technology") || domain)))
        return setError("Enter an industry, country, technology or domain.");
      if (advanced && read("min") && read("max") && Number(read("min")) > Number(read("max")))
        return setError("The minimum headcount exceeds the maximum.");
      action = "accounts";
      query = {
        mode: "source",
        limit,
        ...(read("industry") ? { industry: read("industry") } : {}),
        ...(read("country") ? { country: read("country").toUpperCase() } : {}),
        ...(advanced && read("technology") ? { technology: read("technology") } : {}),
        ...(advanced && domain ? { domain } : {}),
        ...(advanced && read("companyName") ? { name: read("companyName") } : {}),
        ...(advanced && read("min") ? { employeesMin: Number(read("min")) } : {}),
        ...(advanced && read("max") ? { employeesMax: Number(read("max")) } : {}),
      };
    } else if (task === "company") {
      action = "accounts";
      query = { mode: "enrich", domain };
    } else if (task === "verify") {
      action = "addresses";
      query = { mode: "verify", email: read("email").toLowerCase() };
    } else if (task === "find") {
      action = "addresses";
      query = { mode: "find", fullName: read("name"), domain };
    } else {
      action = "prospects";
      query = {
        mode: task,
        domain,
        ...(source ? { title: read("title"), limit } : { fullName: read("name") }),
      };
    }
    if (fresh && !key.current) key.current = crypto.randomUUID();
    setError("");
    setLoading(true);
    try {
      const result = await act(
        action,
        { ...query, maxCostMicros: ceiling, ...(fresh ? { requestKey: key.current } : {}) },
        "Research checked. No records saved.",
      );
      if (!result) return;
      onResult(result);
      setFresh(false);
      key.current = "";
    } finally {
      setLoading(false);
    }
  }
  return (
    <form
      id="treg-lookup"
      aria-label="Research with Treg"
      className={styles.form}
      onSubmit={run}
      onInput={() => setError("")}
    >
      <h2>Research with Treg</h2>
      {!available ? (
        <p>Research is offline. Connect Admetos Research to this Scalar deployment to authorize lookups.</p>
      ) : (
        <>
          <label>
            Task
            <select
              value={task}
              disabled={loading}
              onChange={(e) => prepare({ task: e.target.value as ResearchSeed["task"] })}
            >
              <optgroup label="Companies">
                <option value="accounts">Find companies</option>
                <option value="company">Check a company</option>
              </optgroup>
              <optgroup label="People">
                <option value="source">Find people</option>
                <option value="enrich">Enrich a person</option>
              </optgroup>
              <optgroup label="Work email">
                <option value="find">Find work email</option>
                <option value="verify">Verify an address</option>
              </optgroup>
            </select>
          </label>
          {task === "accounts" ? (
            <>
              <label>
                Industry
                <Input name="industry" placeholder="Robotics" minLength={2} maxLength={120} />
              </label>
              <label>
                Country code
                <Input
                  name="country"
                  pattern="[a-zA-Z]{2}"
                  maxLength={2}
                  placeholder="US"
                  autoCapitalize="characters"
                />
              </label>
            </>
          ) : task === "verify" ? (
            <label>
              Work email
              <Input
                name="email"
                autoComplete="off"
                required
                type="email"
                maxLength={254}
                defaultValue={seed.email}
                placeholder="alex@example.com"
                autoCapitalize="none"
              />
            </label>
          ) : (
            <>
              <label>
                Company domain
                <Input
                  name="domain"
                  maxLength={253}
                  required
                  defaultValue={seed.domain}
                  placeholder="example.com"
                  autoCapitalize="none"
                />
              </label>
              {task === "source" ? (
                <label>
                  Job title
                  <Input name="title" required maxLength={100} placeholder="Head of operations" />
                </label>
              ) : task !== "company" ? (
                <label>
                  Full name
                  <Input
                    name="name"
                    required
                    maxLength={120}
                    defaultValue={seed.name}
                    placeholder="First and last name"
                  />
                </label>
              ) : null}
            </>
          )}
          {source && <ResultLimit />}
          <label>
            Maximum charge (USD)
            <Input
              required
              name="ceiling"
              pattern="([0-9]{1,4})?([.][0-9]{1,6})?"
              inputMode="decimal"
              value={price}
              aria-invalid={invalid}
              aria-describedby="quote-note"
              onChange={(e) => setInput(e.target.value)}
            />
          </label>
          <Button
            type="submit"
            aria-describedby="quote-note"
            className={styles.primary}
            variant="outline"
            size="sm"
            disabled={loading || max === 0 || invalid}
          >
            {loading ? "Checking..." : "Authorize lookup"}
          </Button>
          {task === "accounts" && <CompanyFilters open={advanced} setOpen={setAdvanced} />}
          <p id="quote-note" className={ui.note}>
            {max === 0
              ? "No workspace allowance left."
              : invalid
                ? "Enter $0.000001 to " + usd(max) + " for this lookup."
                : "Admetos can charge up to " + usd(ceiling) + " even if Treg returns no usable match."}{" "}
            {source ? "More rows can cost more. " : ""}
            {cache
              ? "Review matched fields here for six hours."
              : "Results are shown once. Encrypted review is off."}
          </p>
          <div className={ui.actions}>
            <label className={ui.check}>
              <Switch
                aria-label="Authorize a new charge for a repeated search"
                checked={fresh}
                onCheckedChange={(v) => {
                  setFresh(v);
                  key.current = "";
                }}
              />
              New paid lookup
            </label>
            <span>
              {fresh
                ? "This can charge the wallet again, even for a repeat search."
                : "Identical requests reuse today’s receipt until midnight UTC."}
            </span>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
