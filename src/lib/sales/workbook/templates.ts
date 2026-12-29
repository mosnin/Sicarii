import type { Kind, Core } from "../records/contract";
import type { Column, Scalar, Arg, Definition, Op, Attribute } from "./contract";
export const attributes: Record<Attribute, string> = {
  employees: "Employee count",
  country: "Country",
  industry: "Industry",
  jobTitle: "Job title",
  workEmail: "Work email",
};
export const operations: Record<Op, [string, string]> = {
  add: ["Sum", "Add two to six numbers."],
  subtract: ["Difference", "Subtract the second number from the first."],
  multiply: ["Product", "Multiply two to six numbers."],
  divide: ["Ratio", "Divide the first value by a nonzero second value."],
  minimum: ["Minimum", "Choose the lowest of two to six numbers."],
  maximum: ["Maximum", "Choose the highest of two to six numbers."],
  average: ["Average", "Calculate the mean of two to six numbers."],
  observedRate: ["Observed rate", "Successes, then total trials. Both must be whole counts."],
  expectedValue: ["Expected value", "Amount, then a probability from 0 to 1."],
  wilsonLower: [
    "Wilson lower bound",
    "Successes, then total trials. Lower end of a 95% Wilson score interval.",
  ],
  jeffreysMean: [
    "Jeffreys estimate",
    "Successes, then total trials. Mean under the Jeffreys binomial prior.",
  ],
  if: ["If", "A yes or no condition, then the two possible values of the same type."],
  coalesce: ["First available", "Use the first nonblank value. All arguments must have the same type."],
  empty: ["Is blank", "True when the input has no value. Errors still require attention."],
  equal: ["Equals", "Compare two values of the same type."],
  greater: ["Greater than", "Compare two numbers, dates or times of the same type."],
  less: ["Less than", "Compare two numbers, dates or times of the same type."],
  and: ["All true", "Require two to six yes or no conditions."],
  or: ["Any true", "Accept any of two to six yes or no conditions."],
  not: ["Reverse", "Reverse one yes or no value."],
  uppercase: ["Uppercase", "Convert text to uppercase."],
  lowercase: ["Lowercase", "Convert text to lowercase."],
  trim: ["Trim", "Remove spaces before and after the text."],
  concat: ["Combine text", "Join two to six pieces of text. Include any spaces as constants."],
  contains: ["Contains", "Look for the second text inside the first. Letter case matters."],
  daysBetween: ["Days between", "Count calendar days from the first date to the second."],
};
const input = (id: string, label: string, valueType: Scalar): Column => ({
  id,
  label,
  kind: "input",
  valueType,
});
const source = (id: string, label: string, field: Core): Column => ({
  id,
  label,
  kind: "crm",
  field: { kind: "core", field },
});
const fact = (id: string, attribute: Attribute): Column => ({
  id,
  label: attributes[attribute],
  kind: "enrichment",
  attribute,
  freshForMinutes: 60,
});
const ref = (column: string): Arg => ({ op: "ref", column });
const number = (value: string): Arg => ({ op: "literal", type: "NUMBER", value });
const formula = (id: string, label: string, op: Op, ...args: Arg[]): Column => ({
  id,
  label,
  kind: "formula",
  expression: { op, args },
});
export type Starter = { key: string; name: string; detail: string; definition: Definition };
export function starters(kind: Kind): Starter[] {
  const base = (key: string, name: string, detail: string, ...columns: Column[]): Starter => ({
    key,
    name,
    detail,
    definition: { kind, schemaVersion: 1, maxCostMicros: 0, columns },
  });
  return [
    base(
      "blank",
      "Custom workbook",
      "Start with a CRM field and a note.",
      kind === "contact"
        ? source("company", "Employer", "company")
        : source("industry", "Industry", "industry"),
      input("note", "Note", "TEXT"),
    ),
    base(
      "forecast",
      "Weighted value",
      "Multiply amounts by a probability expressed between 0 and 1.",
      input("amount", "Amount", "NUMBER"),
      input("probability", "Probability", "NUMBER"),
      formula("weighted", "Expected value", "expectedValue", ref("amount"), ref("probability")),
    ),
    base(
      "replies",
      "Positive reply rates",
      "Compare success counts with a small-sample estimate and a lower confidence bound.",
      input("positive", "Positive replies", "NUMBER"),
      input("trials", "Delivered", "NUMBER"),
      formula("rate", "Reply rate", "observedRate", ref("positive"), ref("trials")),
      formula("estimate", "Estimated rate", "jeffreysMean", ref("positive"), ref("trials")),
      formula("lower", "95% lower bound", "wilsonLower", ref("positive"), ref("trials")),
    ),
    base(
      "evidence",
      kind === "contact" ? "Contact verification" : "Company qualification",
      kind === "contact"
        ? "Check a title and work address against verified Treg evidence."
        : "Use exact headcount to flag employers with at least 100 staff.",
      ...(kind === "contact"
        ? [
            source("company", "Employer", "company"),
            fact("work_email", "workEmail"),
            fact("title", "jobTitle"),
          ]
        : [
            source("domain", "Domain", "domain"),
            fact("country", "country"),
            fact("staff", "employees"),
            formula("qualified", "100 or more", "greater", ref("staff"), number("99")),
          ]),
    ),
    base(
      "velocity",
      "Elapsed time",
      "Count days between two dates. Negative intervals remain visible.",
      input("first", "First contact", "DATE"),
      input("second", "Response date", "DATE"),
      formula("days", "Days to reply", "daysBetween", ref("first"), ref("second")),
    ),
  ];
}
