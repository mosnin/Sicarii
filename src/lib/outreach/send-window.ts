// Office hours in the RECIPIENT's time zone. Cold email and follow-ups wait
// for the window; replies and answers to inbound leads never wait (someone is
// expecting them). Intl only, no tz dependency.
//
// Zone order: contact.timezone -> entity.timezone -> inferred from a location
// we can map with certainty (one-zone countries and US states) -> the
// tenant's defaultTimezone.

import type { OutboundKind } from "@/generated/prisma/client";

export interface WindowSettings {
  sendWindowStart: number; // local hour, inclusive
  sendWindowEnd: number; // local hour, exclusive
  sendWindowDays: number[]; // 0=Sun..6=Sat
}

const EXEMPT: ReadonlySet<OutboundKind> = new Set<OutboundKind>(["REPLY", "LEAD_ANSWER"]);

export function isWindowExempt(kind: OutboundKind): boolean {
  return EXEMPT.has(kind);
}

export function isValidZone(zone: string | null | undefined): zone is string {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

// Countries that run on a single civil time zone (mainland, for practical
// purposes). Anything with several zones is left out on purpose: no guessing.
const COUNTRY_ZONES: Record<string, string> = {
  "united kingdom": "Europe/London", uk: "Europe/London", gb: "Europe/London", england: "Europe/London", scotland: "Europe/London", wales: "Europe/London",
  ireland: "Europe/Dublin", ie: "Europe/Dublin",
  germany: "Europe/Berlin",deutschland: "Europe/Berlin",
  france: "Europe/Paris", fr: "Europe/Paris",
  netherlands: "Europe/Amsterdam", nl: "Europe/Amsterdam", "the netherlands": "Europe/Amsterdam",
  belgium: "Europe/Brussels", be: "Europe/Brussels",
  italy: "Europe/Rome", it: "Europe/Rome",
  switzerland: "Europe/Zurich", ch: "Europe/Zurich",
  austria: "Europe/Vienna", at: "Europe/Vienna",
  sweden: "Europe/Stockholm", se: "Europe/Stockholm",
  norway: "Europe/Oslo", no: "Europe/Oslo",
  denmark: "Europe/Copenhagen", dk: "Europe/Copenhagen",
  finland: "Europe/Helsinki", fi: "Europe/Helsinki",
  poland: "Europe/Warsaw", pl: "Europe/Warsaw",
  "czech republic": "Europe/Prague", czechia: "Europe/Prague", cz: "Europe/Prague",
  greece: "Europe/Athens", gr: "Europe/Athens",
  israel: "Asia/Jerusalem",
  india: "Asia/Kolkata",
  japan: "Asia/Tokyo", jp: "Asia/Tokyo",
  singapore: "Asia/Singapore", sg: "Asia/Singapore",
  "south korea": "Asia/Seoul", korea: "Asia/Seoul", kr: "Asia/Seoul",
  "hong kong": "Asia/Hong_Kong", hk: "Asia/Hong_Kong",
  philippines: "Asia/Manila", ph: "Asia/Manila",
  "united arab emirates": "Asia/Dubai", uae: "Asia/Dubai", ae: "Asia/Dubai",
  "south africa": "Africa/Johannesburg", za: "Africa/Johannesburg",
  nigeria: "Africa/Lagos", ng: "Africa/Lagos",
  kenya: "Africa/Nairobi", ke: "Africa/Nairobi",
  "new zealand": "Pacific/Auckland", nz: "Pacific/Auckland",
  argentina: "America/Argentina/Buenos_Aires",
  colombia: "America/Bogota",
  peru: "America/Lima", pe: "America/Lima",
};

// US states (and DC) that sit entirely in one zone. Split states are omitted.
const US_STATE_ZONES: Record<string, string> = {
  CT: "America/New_York", DE: "America/New_York", DC: "America/New_York", GA: "America/New_York", ME: "America/New_York",
  MD: "America/New_York", MA: "America/New_York", NH: "America/New_York", NJ: "America/New_York", NY: "America/New_York",
  NC: "America/New_York", OH: "America/New_York", PA: "America/New_York", RI: "America/New_York", SC: "America/New_York",
  VT: "America/New_York", VA: "America/New_York", WV: "America/New_York",
  AL: "America/Chicago", AR: "America/Chicago", IL: "America/Chicago", IA: "America/Chicago", LA: "America/Chicago",
  MN: "America/Chicago", MS: "America/Chicago", MO: "America/Chicago", OK: "America/Chicago", WI: "America/Chicago",
  CO: "America/Denver", MT: "America/Denver", NM: "America/Denver", UT: "America/Denver", WY: "America/Denver",
  AZ: "America/Phoenix",
  CA: "America/Los_Angeles", NV: "America/Los_Angeles", WA: "America/Los_Angeles",
  HI: "Pacific/Honolulu",
};

const US_STATE_NAMES: Record<string, string> = {
  connecticut: "CT", delaware: "DE", "district of columbia": "DC", georgia: "GA", maine: "ME", maryland: "MD",
  massachusetts: "MA", "new hampshire": "NH", "new jersey": "NJ", "new york": "NY", "north carolina": "NC", ohio: "OH",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", vermont: "VT", virginia: "VA", "west virginia": "WV",
  alabama: "AL", arkansas: "AR", illinois: "IL", iowa: "IA", louisiana: "LA", minnesota: "MN", mississippi: "MS",
  missouri: "MO", oklahoma: "OK", wisconsin: "WI", colorado: "CO", montana: "MT", "new mexico": "NM", utah: "UT",
  wyoming: "WY", arizona: "AZ", california: "CA", nevada: "NV", washington: "WA", hawaii: "HI",
};

// State codes that are also ISO country codes: ambiguous without a ZIP or "USA".
const COUNTRY_CODE_COLLISIONS = new Set(["CA", "DE", "GA", "MA", "MD", "ME", "NC", "PA", "SC", "VA", "AL", "AR", "IL", "MN", "MS", "MO", "CO", "MT", "AZ", "LA", "IN"]);

const US_MARKERS = new Set(["us", "usa", "united states", "united states of america", "u.s.", "u.s.a."]);

/** Map a free-text location to a zone only when the mapping is certain. */
export function inferZoneFromLocation(location: string | null | undefined): string | null {
  if (!location) return null;
  const parts = location.split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const lower = parts.map((p) => p.toLowerCase().replace(/\s+/g, " "));
  const last = lower[lower.length - 1];

  // US: "City, CA 94105", "City, CA, USA", "City, California", "City, NY".
  // A two-letter code that is also a country code ("CA" Canada, "DE"
  // Germany) only counts as a state with a ZIP or a USA tail.
  const usTail = US_MARKERS.has(last);
  const candidates = usTail ? parts.slice(0, -1) : parts;
  if (candidates.length) {
    const tail = candidates[candidates.length - 1];
    const zip = /\s\d{5}(-\d{4})?$/.test(tail);
    const raw = tail.replace(/\s+\d{5}(-\d{4})?$/, "").trim();
    const name = raw.toLowerCase();
    let code: string | undefined;
    if (/^[A-Z]{2}$/.test(raw)) {
      if (usTail || zip || (parts.length > 1 && !COUNTRY_CODE_COLLISIONS.has(raw))) code = raw;
    } else if (US_STATE_NAMES[name] && (usTail || zip || parts.length > 1) && (name !== "georgia" || usTail || zip)) {
      code = US_STATE_NAMES[name];
    }
    if (code && US_STATE_ZONES[code]) return US_STATE_ZONES[code];
  }
  if (usTail) return null; // a US location we could not pin to a one-zone state

  return COUNTRY_ZONES[last] ?? null;
}

export interface ZoneInputs {
  contactTimezone?: string | null;
  entityTimezone?: string | null;
  contactLocation?: string | null;
  entityLocation?: string | null;
  defaultTimezone: string;
}

export function resolveZone(i: ZoneInputs): string {
  if (isValidZone(i.contactTimezone)) return i.contactTimezone;
  if (isValidZone(i.entityTimezone)) return i.entityTimezone;
  const inferred = inferZoneFromLocation(i.contactLocation) ?? inferZoneFromLocation(i.entityLocation);
  if (inferred) return inferred;
  return isValidZone(i.defaultTimezone) ? i.defaultTimezone : "America/New_York";
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  weekday: number; // 0=Sun
}

// A window scan can touch 768 quarter-hours. Reuse the formatter across
// those instants and across mailboxes, with a bound on arbitrary zone input.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string) {
  const cached = formatters.get(zone);
  if (cached) return cached;
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
  });
  if (formatters.size >= 128) formatters.delete(formatters.keys().next().value!);
  formatters.set(zone, f);
  return f;
}

export function localParts(at: Date, zone: string): LocalParts {
  const f=formatter(zone);
  const p: Record<string, string> = {};
  for (const part of f.formatToParts(at)) p[part.type] = part.value;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    weekday: WEEKDAY[p.weekday] ?? 0,
  };
}

export function isInsideWindow(now: Date, zone: string, s: WindowSettings): boolean {
  const p = localParts(now, zone);
  return s.sendWindowDays.includes(p.weekday) && p.hour >= s.sendWindowStart && p.hour < s.sendWindowEnd;
}

const QUARTER = 15 * 60_000;

/** The next instant the window opens (or `now` if it is open). Every real
 *  zone offset is a multiple of 15 minutes, so stepping on UTC quarter hours
 *  lands exactly on the local opening hour. Null when the window can never
 *  open (no days, or start >= end). */
export function nextOpening(now: Date, zone: string, s: WindowSettings): Date | null {
  if (isInsideWindow(now, zone, s)) return now;
  if (!s.sendWindowDays.length || s.sendWindowStart >= s.sendWindowEnd) return null;
  let t = Math.ceil(now.getTime() / QUARTER) * QUARTER;
  const limit = now.getTime() + 8 * 86_400_000;
  for (; t <= limit; t += QUARTER) {
    const d = new Date(t);
    if (isInsideWindow(d, zone, s)) return d;
  }
  return null;
}

/** Midnight at the start of `now`'s local day in `zone`, as a UTC instant. */
export function startOfLocalDay(now: Date, zone: string): Date {
  const p = localParts(now, zone);
  const wallMidnight = Date.UTC(p.year, p.month - 1, p.day);
  // offset = wall clock - UTC; refine twice to settle across a DST change.
  let guess = wallMidnight;
  for (let i = 0; i < 2; i++) {
    const q = localParts(new Date(guess), zone);
    const wall = Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute);
    guess = wallMidnight - (wall - guess);
  }
  // Midnight can be skipped or repeated. For example, Chile advances
  // straight from 23:59 to 01:00. Do not grant a second daily allowance
  // during that transition or count the prior day's last hour.
  const sameDay = (ms: number) => {
    const q = localParts(new Date(ms),zone);
    return q.year===p.year && q.month===p.month && q.day===p.day;
  };
  if (guess<=+now && sameDay(guess) && !sameDay(guess-1)) return new Date(guess);
  let lo=+now - 48 * 3600000, hi=+now;
  while(hi-lo>1) {
    const mid=lo+Math.floor((hi-lo)/2);
    if(sameDay(mid)) hi=mid;
    else lo=mid;
  }
  return new Date(hi);
}
