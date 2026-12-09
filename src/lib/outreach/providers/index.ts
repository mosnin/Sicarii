// STUB for builder B's worktree only: builder A owns the real providers
// (gmail, microsoft, smtp) and this file. The integrator keeps A's version.

import type { Mailbox } from "@/generated/prisma/client";
import type { MailProvider } from "./types";
import { OpError } from "@/lib/op-error";

export function providerFor(mailbox: Pick<Mailbox, "provider">): MailProvider {
  throw new OpError(`Mail provider not available (${mailbox.provider})`, 501);
}

export { MaybeSentError } from "./types";
export type { MailProvider, OutgoingMessage, SendResult, FetchedMessage, FetchResult } from "./types";
