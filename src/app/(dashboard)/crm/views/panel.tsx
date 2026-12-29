"use client";
import { useRef, useState, type ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetHeader,
  SheetBody,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ValueType, Option } from "@/lib/sales/records/contract";
import ui from "./views.module.css";

export function Panel({ close, children }: { close: () => void; children: ReactNode }) {
  const main = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const [asking, ask] = useState(false);
  function requestClose() {
    if (main.current?.querySelector("fieldset:disabled[aria-busy=true]")) return;
    if (touched.current) ask(true);
    else close();
  }
  return (
    <Sheet
      open
      onOpenChange={({ open }) => {
        if (!open) requestClose();
      }}
    >
      <SheetContent className={ui.sheet}>
        <div
          className={ui.panel}
          ref={main}
          onChangeCapture={(e) => {
            if (!(e.target as HTMLElement).closest("[data-transient]")) touched.current = true;
          }}
        >
          {asking && (
            <div className={ui.confirm} role="alert">
              <p>Discard the changes in this panel?</p>
              <div className={ui.inline}>
                <Button variant="outline" size="sm" onClick={() => ask(false)}>
                  Keep editing
                </Button>
                <Button variant="destructive" size="sm" onClick={close}>
                  Discard
                </Button>
              </div>
            </div>
          )}
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
}
export function Contents({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <SheetHeader className="mr-10">
        <div className={ui.apart}>
          <SheetTitle>{title}</SheetTitle>
          {action}
        </div>
        <SheetDescription>{subtitle}</SheetDescription>
      </SheetHeader>
      <SheetBody className={ui.body}>
        <div className={ui.stack}>{children}</div>
      </SheetBody>
    </>
  );
}
export function Problem({ text }: { text?: string }) {
  return text ? (
    <p role="alert" className={ui.problem}>
      {text}
    </p>
  ) : null;
}
export function Check({
  id,
  checked,
  onChange,
  children,
  disabled,
}: {
  id: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className={ui.choice}>
      <Checkbox
        ids={{ hiddenInput: id, label: id + "-name" }}
        checked={checked}
        disabled={disabled}
        onCheckedChange={({ checked }) => onChange(checked === true)}
      />
      <label htmlFor={id} id={id + "-name"}>
        {children}
      </label>
    </div>
  );
}
type InputProps = {
  type: ValueType;
  raw: string;
  update: (v: string) => void;
  options?: Option[];
  filter?: boolean;
  name?: string;
};
export function ValueControl({
  type,
  raw,
  update,
  options = [],
  filter = false,
  name = "Value",
}: InputProps) {
  const select = type === "BOOLEAN" || type === "SINGLE_SELECT";
  const time = type === "DATETIME";
  const unsupported =
    type === "SINGLE_SELECT" && raw && !options.some((o) => o.id === raw && (!o.archived || filter));
  return (
    <label>
      {name}
      {time ? " (UTC)" : ""}
      {select ? (
        <select required value={raw} onChange={(e) => update(e.target.value)}>
          <option value="">Choose a value</option>
          {type === "BOOLEAN" ? (
            <>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </>
          ) : (
            options
              .filter((o) => !o.archived || filter)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                  {o.archived ? " (archived)" : ""}
                </option>
              ))
          )}
          {unsupported && (
            <option disabled value={raw}>
              Unavailable option
            </option>
          )}
        </select>
      ) : type === "TEXT" && !filter ? (
        <Textarea maxLength={2000} value={raw} onChange={(e) => update(e.target.value)} />
      ) : (
        <Input
          type={type === "DATE" ? "date" : time ? "datetime-local" : type === "URL" ? "url" : "text"}
          required={type !== "TEXT"}
          step={time ? "0.001" : undefined}
          inputMode={type === "NUMBER" ? "decimal" : undefined}
          maxLength={2000}
          placeholder={type === "URL" ? "https://" : undefined}
          value={time ? raw.replace(/Z$/, "") : raw}
          onChange={(e) => update(time && e.target.value ? e.target.value + "Z" : e.target.value)}
        />
      )}
    </label>
  );
}
