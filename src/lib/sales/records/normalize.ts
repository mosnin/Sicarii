import { OpError } from "@/lib/op-error";
import { coreTypes, inputText, type CatalogItem, type ValueType, type Typed } from "./contract";

export function decimal(s: string) {
  if (!/^-?\d{1,20}(?:\.\d{1,12})?$/.test(s))
    throw new OpError("Use up to 20 whole digits and 12 fractional digits. Omit commas and exponents.");
  const [whole, fraction = ""] = s.replace(/^-/, "").split(".");
  const n = whole.replace(/^0+(?=\d)/, "");
  const f = fraction.replace(/0+$/, "");
  return (s.startsWith("-") && (n !== "0" || f) ? "-" : "") + n + (f ? "." + f : "");
}
export function day(s: string) {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    s.startsWith("0000") ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw new OpError("Use a real date in YYYY-MM-DD form.");
  return s;
}
export function instant(s: string) {
  day(s.slice(0, 10));
  if (
    !/^.{10}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(
      s,
    ) ||
    !Number.isFinite(Date.parse(s))
  )
    throw new OpError("Include the time and a zone such as Z or +02:00.");
  const t = new Date(s).toISOString();
  if (t.length !== 24 || t.startsWith("0000")) throw new OpError("Use a year between 0001 and 9999 in UTC.");
  return t;
}
export function normalize(
  f: Pick<CatalogItem, "options" | "valueType">,
  raw: Typed,
  allowArchived = false,
): string {
  if (raw.type !== f.valueType) throw new OpError("Use the current field type.", 409);
  const value = raw.value;
  if (f.valueType === "BOOLEAN") {
    if (typeof value !== "boolean") throw new OpError("Choose yes or no.");
    return value ? "true" : "false";
  }
  if (typeof value !== "string" || !inputText.safeParse(value).success)
    throw new OpError("Use a string with at most 2,000 characters and no control codes.");
  if (f.valueType === "TEXT") return value;
  const v = value.trim();
  switch (f.valueType) {
    case "NUMBER":
      return decimal(v);
    case "DATE":
      return day(v);
    case "DATETIME":
      return instant(v);
    case "URL": {
      if (/^https?:\/\/[^/]/i.test(v) && !/[\s\\]/u.test(v)) {
        const url = URL.parse(v);
        if (url && !url.username && !url.password && url.hostname && url.href.length <= 2000) return url.href;
      }
      throw new OpError("Enter an HTTP or HTTPS URL without credentials or spaces.");
    }
    case "SINGLE_SELECT": {
      if (!f.options.some((o) => o.id === v && (allowArchived || !o.archived)))
        throw new OpError("Choose a current option from this field.");
      return v;
    }
  }
}
export function display(type: ValueType, v: string | null, options: CatalogItem["options"] = []) {
  if (v === null) return "Blank";
  if (type === "SINGLE_SELECT") {
    const opt = options.find((o) => o.id === v);
    return opt ? opt.label + (opt.archived ? " (archived)" : "") : "Unavailable option";
  }
  if (type === "BOOLEAN") return v === "true" ? "Yes" : "No";
  if (type === "DATETIME") return v.replace("T", " ").replace(/(:\d\d)\.000Z$/, "$1Z");
  return v === "" ? "Empty text" : v;
}

const coreKeys = new Set([
  ...Object.keys(coreTypes).map((n) => n.toLowerCase()),
  "constructor",
  "prototype",
  "id",
  "tags",
  "userid",
  "workspace",
  "actor",
  "permission",
  "suppression",
  "consent",
]);
export function checkDefinition(f: CatalogItem, previous?: CatalogItem) {
  if (f.key.endsWith("__revision") || coreKeys.has(f.key.replaceAll("_", "")))
    throw new OpError("Use a distinct key for this custom field.");
  if (f.valueType !== "SINGLE_SELECT") {
    if (f.options.length) throw new OpError("Only single select fields have options.");
    return;
  }
  if (!f.options.some((o) => !o.archived)) throw new OpError("Keep at least one active option.");
  const ids = new Set(f.options.map((o) => o.id));
  const labels = new Set(f.options.map((o) => o.label.normalize("NFKC").toLowerCase()));
  if (
    ids.size !== f.options.length ||
    labels.size !== f.options.length ||
    f.options.some((o, i) => o.rank !== i)
  )
    throw new OpError("Give every option a unique ID, label and position starting at zero.");
  if (previous?.options.some((o) => !ids.has(o.id)))
    throw new OpError("Archive an option to preserve its history.");
}
