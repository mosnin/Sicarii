// Pick the MailProvider for a connected inbox. The send engine and the inbox
// sync only ever talk to this interface.

import type { Mailbox } from "@/generated/prisma/client";
import type { MailProvider } from "./types";
import { gmailProvider } from "./gmail";
import { microsoftProvider } from "./microsoft";
import { smtpProvider } from "./smtp";
import { agentMailProvider } from "./agentmail";

export function providerFor(mailbox: Pick<Mailbox, "provider">): MailProvider {
  switch (mailbox.provider) {
    case "AGENTMAIL": return agentMailProvider;
    case "GMAIL":
      return gmailProvider;
    case "MICROSOFT":
      return microsoftProvider;
    case "SMTP":
      return smtpProvider;
  }
}

export { MaybeSentError } from "./types";
export type { MailProvider, OutgoingMessage, SendResult, FetchedMessage, FetchResult } from "./types";
export { MailAuthError } from "./shared";
