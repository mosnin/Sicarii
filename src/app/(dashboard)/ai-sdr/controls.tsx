"use client";
import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import ui from "@/components/sales/setup.module.css";

type CheckProps = { label: string; checked: boolean; disabled?: boolean; onChange: (next: boolean) => void };
export function Check({ label, checked, disabled, onChange }: CheckProps) {
  const id = useId();
  return (
    <div className={ui.tools}>
      <Checkbox
        ids={{ hiddenInput: id, label: id + "-label" }}
        aria-labelledby={id + "-label"}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => onChange(v.checked === true)}
      />
      <label id={id + "-label"} htmlFor={id}>
        {label}
      </label>
    </div>
  );
}

export function selected<T>(values: T[], value: T, on: boolean) {
  return on ? [...new Set([...values, value])] : values.filter((v) => v !== value);
}
