// Channels' call shape (text first, with a length cap) over the one fence
// implementation in src/lib/outreach/untrusted.ts.

import { wrapUntrusted as fence } from "@/lib/outreach/untrusted";

export function wrapUntrusted(text: string, label = "external text", maxChars = 6000): string {
  return fence(label, text.length > maxChars ? text.slice(0, maxChars) : text);
}
