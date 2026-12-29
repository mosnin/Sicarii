import { describe, it, expect } from "vitest";
import { detectOptOut, detectEscalation, stripQuotedText } from "@/lib/outreach/opt-out-rules";

const FOOTER = "If this isn't relevant, reply \"stop\" and I won't write again.";
const optOut = (text: string, subject?: string) => detectOptOut(stripQuotedText(text, [FOOTER]), subject);

describe("opt-out rules: positives across languages", () => {
  const cases: [string, string][] = [
    ["Please unsubscribe me.", "en.unsubscribe"],
    ["Remove me from your list", "en.remove_me"],
    ["Take me off this list please", "en.remove_me"],
    ["Stop emailing me.", "en.stop_contacting"],
    ["Do not contact me again", "en.dont_contact"],
    ["Not interested, please stop", "en.not_interested_stop"],
    ["STOP", "bare_stop"],
    ["Stop please!", "bare_stop"],
    ["Quiero darme de baja", "es.baja"],
    ["Por favor no me escriba más", "es.no_escribir"],
    ["Merci de me désabonner", "fr.desabonner"],
    ["Je ne souhaite plus recevoir vos emails", "fr.ne_plus"],
    ["נא להסיר אותי מהרשימה", "he.remove"],
    ["הסר", "he.remove"],
    ["תפסיקו לשלוח לי", "he.stop"],
    ["Bitte abmelden", "de.abmelden"],
    ["Keine E-Mails mehr bitte", "de.keine_mails"],
    ["Quero descadastrar meu email", "pt.descadastrar"],
    ["Parem de me enviar isso", "pt.parar"],
    ["Cancellami dalla lista", "it.cancellami"],
    ["Non voglio ricevere più email", "it.non_scrivere"],
  ];
  for (const [text, rule] of cases) {
    it(`${rule}: "${text}"`, () => {
      const m = optOut(text);
      expect(m).not.toBeNull();
      expect(m!.rule).toBe(rule);
      expect(m!.matched.length).toBeGreaterThan(0);
    });
  }
});

describe("opt-out rules: negations do not fire", () => {
  const negatives = [
    "Please don't unsubscribe me, I like these",
    "I do not want to unsubscribe",
    "Not unsubscribe, just send it later",
    "Don't stop, this is great",
    "Can't stop thinking about your product",
    "No quiero darme de baja todavía",
    "Je ne veux pas me désabonner",
    "Ich möchte mich nicht abmelden",
    "Não quero descadastrar",
    "לא להסיר בבקשה",
    "Not interested right now, maybe next quarter",
    "Sounds good, let's talk Tuesday",
  ];
  for (const text of negatives) {
    it(`"${text}"`, () => expect(optOut(text)).toBeNull());
  }
});

describe("quoted history and our own footer are ignored", () => {
  it("ignores an opt-out word only in > quoted lines", () => {
    expect(optOut("Sounds great, send me times.\n\n> Reply unsubscribe to stop hearing from me")).toBeNull();
  });

  it("cuts at an On ... wrote: line (wrapped over two lines too)", () => {
    expect(optOut("Yes, interested!\n\nOn Tue, Dec 8, 2026 at 9:00 AM Dana <dana@scalar.dev>\nwrote:\nPlease unsubscribe if not relevant")).toBeNull();
    expect(optOut("Interesado.\n\nEl mar, 8 dic 2026 a las 9:00, Dana escribió:\ndarse de baja")).toBeNull();
    expect(optOut("Gerne.\n\nAm 08.12.2026 um 09:00 schrieb Dana <d@x.com>:\nabmelden")).toBeNull();
  });

  it("cuts at our footer line even when it is not quoted", () => {
    const body = `Thanks, let's chat next week.\n\nDana\n${FOOTER}\nunsubscribe`;
    expect(optOut(body)).toBeNull();
  });

  it("cuts at an Outlook header block and a signature", () => {
    expect(optOut("Happy to talk.\n\nFrom: Dana <d@x.com>\nSent: Monday\nSubject: hi\n\nstop emailing me if not relevant")).toBeNull();
    expect(optOut("Happy to talk.\n-- \nAcme Inc | unsubscribe preferences")).toBeNull();
  });

  it("still catches the opt-out above the quote", () => {
    const m = optOut("Please remove me.\n\nOn Mon, Dec 7, 2026, Dana wrote:\n> Hi there");
    expect(m?.rule).toBe("en.remove_me");
  });

  it("checks a fresh subject but not a Re: subject", () => {
    expect(optOut("", "Unsubscribe")?.rule).toBe("en.unsubscribe");
    expect(optOut("thanks", "Re: how to unsubscribe from tools you don't use")).toBeNull();
  });
});

describe("escalation", () => {
  it("fires on legal and complaint words in several languages", () => {
    expect(detectEscalation("My lawyer will be in touch")?.rule).toBe("en.legal");
    expect(detectEscalation("This is spam and I will report you")).not.toBeNull();
    expect(detectEscalation("Cease and desist immediately")?.rule).toBe("en.legal");
    expect(detectEscalation("Voy a hablar con mi abogado")?.rule).toBe("es.legal");
    expect(detectEscalation("Je vais porter plainte")?.rule).toBe("fr.legal");
    expect(detectEscalation("אני אתבע אותכם")?.rule).toBe("he.legal");
  });

  it("does not fire on an ordinary reply or a spam-folder mention", () => {
    expect(detectEscalation("Found this in my spam folder, but yes, interested")).toBeNull();
    expect(detectEscalation("Sure, send over the details")).toBeNull();
  });
});
