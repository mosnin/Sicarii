// Research bills in micro-USD. Accept exact decimal strings, including
// sub-cent quotes, without rounding a floating point amount upward.
export function micros(input: string, maximum = 2_000_000_000): number | null {
  const parsed = /^(?:(\d{1,4})(?:\.(\d{1,6}))?|\.(\d{1,6}))$/.exec(input.trim());
  if (!parsed) return null;
  const value = Number(parsed[1] ?? 0) * 1_000_000 + Number((parsed[2] ?? parsed[3] ?? "").padEnd(6, "0"));
  return value <= maximum ? value : null;
}
export function decimal(value: number, fixed = false) {
  const cents = String(value % 1_000_000).padStart(6, "0");
  return (
    String(Math.floor(value / 1_000_000)) +
    "." +
    (fixed ? cents : cents.slice(0, 2) + cents.slice(2).replace(/0+$/, ""))
  );
}

export const usd = (value: number) => "$" + decimal(value);
