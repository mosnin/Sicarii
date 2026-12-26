// Booking detection (Card 0020, gap row 21). "I booked a time", "see you on
// Tuesday", "calendar invite accepted": record the meeting and stop the
// follow-ups. Deterministic phrases only; the start time is read when the
// reply states one, otherwise the meeting is placed a day out and flagged.

import { normalizeForRules } from "@/lib/outreach/opt-out-rules";

export interface BookingMatch {
  matched: string;
  /** Parsed start, or null when the reply names no date. */
  startsAt: Date | null;
}

const BOOKING_RE =
  /(?<![\p{L}])(?:i(?:'ve| have)? (?:just )?booked|we(?:'ve| have)? (?:just )?booked|just booked|booked (?:a|the|some) (?:time|slot|call|meeting|demo)|(?:i|we)(?:'ve| have)? scheduled (?:a|the) (?:call|meeting|demo|time)|see you (?:on|then|next|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)|(?:calendar )?invit(?:e|ation) accepted|accepted (?:your|the) (?:calendar )?invit(?:e|ation)|^accepted:|reserve un horario|ya agende|nos vemos el|j'ai reserve|a bientot le|ich habe (?:einen termin )?gebucht|bis (?:montag|dienstag|mittwoch|donnerstag|freitag)|agendei|ho prenotato|קבעתי|נתראה ב)(?![\p{L}])/mu;

const NEGATED_RE = /(?:haven't|have not|didn't|did not|not yet|no he|todavia no|pas encore|noch nicht|ainda nao|non ho|עוד לא|לא)\s*$/u;

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function parseTime(text: string): { h: number; m: number } | null {
  const m = text.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i) ?? text.match(/\bat\s+(\d{1,2}):(\d{2})\b/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return { h, m: min };
}

/** Read a date (and time) from free text, relative to `now`. UTC-based; flagged for confirmation upstream. */
export function parseMeetingDate(text: string, now: Date = new Date()): Date | null {
  const t = text.toLowerCase();
  const time = parseTime(t) ?? { h: 15, m: 0 };
  let day: Date | null = null;

  const iso = t.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) day = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));

  if (!day) {
    const monthAlt = MONTHS.map((m) => `${m}|${m.slice(0, 3)}`).join("|");
    const md = t.match(new RegExp(`\\b(${monthAlt})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`)) ?? null;
    const dm = md ? null : t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${monthAlt})\\b`));
    const monthName = md?.[1] ?? dm?.[2];
    const dayNum = Number(md?.[2] ?? dm?.[1]);
    if (monthName && dayNum >= 1 && dayNum <= 31) {
      const mi = MONTHS.findIndex((m) => m.startsWith(monthName.slice(0, 3)));
      let year = now.getUTCFullYear();
      const candidate = Date.UTC(year, mi, dayNum);
      if (candidate < now.getTime() - 24 * 3600_000) year += 1;
      day = new Date(Date.UTC(year, mi, dayNum));
    }
  }

  if (!day && /\btomorrow\b/.test(t)) day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));

  if (!day) {
    const wd = WEEKDAYS.findIndex((w) => new RegExp(`\\b${w}\\b`).test(t));
    if (wd >= 0) {
      const diff = (wd - now.getUTCDay() + 7) % 7 || 7;
      day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diff));
    }
  }
  if (!day) return null;
  day.setUTCHours(time.h, time.m, 0, 0);
  return day;
}

/** Detect that the person says they booked (or accepted) a meeting. */
export function detectBooking(cleanText: string, now: Date = new Date()): BookingMatch | null {
  const text = normalizeForRules(cleanText);
  const m = BOOKING_RE.exec(text);
  if (!m || m.index === undefined) return null;
  if (NEGATED_RE.test(text.slice(Math.max(0, m.index - 20), m.index))) return null;
  // Read the date from the sentence around the match first, then the whole reply.
  const around = text.slice(Math.max(0, m.index - 80), m.index + 160);
  return { matched: m[0].trim(), startsAt: parseMeetingDate(around, now) ?? parseMeetingDate(text, now) };
}
