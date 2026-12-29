"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { setupRequest, shortDate } from "@/components/sales/use-setup";
import ui from "@/components/sales/setup.module.css";
import { sourceInput, type Proof } from "@/lib/knowledge";

type Action = (edit: Record<string, unknown>, message: string) => Promise<boolean>;
type Props = { busy: boolean; save: Action };
export function AddEvidence({ busy, save }: Props) {
  const [problem, setProblem] = useState("");
  return (
    <form
      className={ui.stack}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const source = sourceInput.safeParse({
          statement: fields.get("statement"),
          url: fields.get("url"),
          days: Number(fields.get("days")),
        });
        if (!source.success) {
          setProblem(
            "Enter a public HTTPS link, a statement of 8 to 700 characters and a lifetime of 1 to 365 days.",
          );
          return;
        }
        setProblem("");
        if (await save({ action: "publish", source: source.data }, "Statement approved.")) form.reset();
      }}
    >
      <div>
        <h2>Approve a statement</h2>
        <p>
          Open the original source and check the exact wording first. Scalar stores the link without visiting
          it.
        </p>
      </div>
      <label className={ui.field}>
        Statement
        <Textarea name="statement" minLength={8} maxLength={700} required rows={3} disabled={busy} />
      </label>
      <label className={ui.field}>
        Source URL
        <Input name="url" type="url" maxLength={400} required placeholder="https://" disabled={busy} />
      </label>
      <label className={ui.field}>
        Valid for (days)
        <Input
          name="days"
          type="number"
          step={1}
          min={1}
          max={365}
          required
          defaultValue={30}
          disabled={busy}
        />
      </label>
      {problem && (
        <p className={ui.error} role="alert">
          {problem}
        </p>
      )}
      <div>
        <Button size="sm" disabled={busy}>
          Approve statement
        </Button>
      </div>
    </form>
  );
}

function Verify({
  source,
  revision,
  marker,
}: {
  source: Proof;
  revision: number;
  marker: string | undefined;
}) {
  const [text, write] = useState(source.statement);
  const [busy, setBusy] = useState(false);
  const [result, show] = useState("");
  return (
    <form
      className={ui.compact}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        show("");
        try {
          const status = await setupRequest<{ exact: boolean; checkedAt: string }>(
            "/api/knowledge/verify-claims",
            marker,
            {
              method: "POST",
              body: JSON.stringify({
                expectedRevision: revision,
                claims: [{ sourceId: source.id, statement: text }],
              }),
            },
          );
          show(
            (status.exact ? "Exact match" : "No current match") + " at " + shortDate(status.checkedAt) + ".",
          );
        } catch (e) {
          show((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className={ui.field}>
        Wording to compare
        <Textarea
          required
          maxLength={700}
          rows={2}
          value={text}
          disabled={busy}
          onChange={(e) => {
            write(e.currentTarget.value);
            show("");
          }}
        />
      </label>
      <p>Checks wording against this approved statement. It cannot verify the underlying claim.</p>
      <div className={ui.tools}>
        <Button size="sm" variant="outline" disabled={busy || !text.trim()}>
          Compare
        </Button>
        {result && <span role="status">{result}</span>}
      </div>
    </form>
  );
}

export function EvidenceRow({
  source,
  admin,
  revision,
  marker,
  busy,
  save,
}: Props & { source: Proof; admin: boolean; revision: number; marker: string | undefined }) {
  const [mode, setMode] = useState<"verify" | "revoke" | null>(null);
  return (
    <li className={ui.compact}>
      <div className={ui.block}>{source.statement}</div>
      <div className={ui.row}>
        <a href={source.url} target="_blank" rel="noreferrer">
          {new URL(source.url).hostname}
        </a>
        <small>Expires {shortDate(source.expiresAt)}</small>
      </div>
      <div className={ui.tools}>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          aria-expanded={mode === "verify"}
          onClick={() => setMode(mode === "verify" ? null : "verify")}
        >
          Check wording
        </Button>
        {admin && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-expanded={mode === "revoke"}
            onClick={() => setMode(mode === "revoke" ? null : "revoke")}
          >
            Withdraw
          </Button>
        )}
      </div>
      {mode === "verify" && <Verify key={revision} source={source} revision={revision} marker={marker} />}
      {admin && mode === "revoke" && (
        <div className={ui.compact}>
          <p>Remove this statement from future drafts. Review any existing drafts separately.</p>
          <div className={ui.tools}>
            <Button
              disabled={busy}
              size="sm"
              variant="destructive"
              onClick={() => void save({ action: "revoke", id: source.id }, "Statement withdrawn.")}
            >
              Confirm withdrawal
            </Button>
            <Button size="sm" disabled={busy} variant="ghost" onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
