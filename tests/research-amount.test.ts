import { it, expect } from "vitest";
import { micros, decimal, usd } from "@/lib/sales/amount";

it("quotes every permitted micro-dollar ceiling exactly", () => {
  for (let n = 0; n <= 250_000; n++) {
    if (micros(decimal(n)) !== n || micros(decimal(n, true)) !== n)
      throw new Error("Unexpected rounding at " + n);
  }
  expect(usd(800)).toBe("$0.0008");
  expect(micros(".000001")).toBe(1);
  expect(micros("2000.00")).toBe(2_000_000_000);
  for (const x of ["", "1.1234567", "-5", "+3", "0,25", "12e-4", "USD 5", "1 500", "2000.000001"])
    expect(micros(x)).toBeNull();
  expect(micros(".250001", 250_000)).toBeNull();
});
