import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { detectFormTool, parseFormLead, parseFormFields } from "@/lib/outreach/form-leads";

describe("detectFormTool", () => {
  it("recognizes the common form tools by sender", () => {
    expect(detectFormTool("notifications@typeform.com")).toBe("Typeform");
    expect(detectFormTool("no-reply@tally.so")).toBe("Tally");
    expect(detectFormTool("noreply@jotform.com")).toBe("Jotform");
    expect(detectFormTool("noreply@formspree.io")).toBe("Formspree");
    expect(detectFormTool("formresponses@netlify.com")).toBe("Netlify Forms");
    expect(detectFormTool("no-reply-forms@webflow.com")).toBe("Webflow");
    expect(detectFormTool("form-submission@squarespace.info")).toBe("Squarespace");
    expect(detectFormTool("forms-receipts-noreply@google.com")).toBe("Google Forms");
    expect(detectFormTool("notifications@cognitoforms.com")).toBe("Cognito Forms");
  });

  it("does not take every google.com or look-alike address", () => {
    expect(detectFormTool("someone@google.com")).toBeNull();
    expect(detectFormTool("bob@nottypeform.com")).toBeNull();
    expect(detectFormTool("jordan@acme.com")).toBeNull();
  });

  it("honors tenant-listed senders (address or domain)", () => {
    expect(detectFormTool("leads@mysite.com", ["leads@mysite.com"])).toBe("Form");
    expect(detectFormTool("wp@forms.mysite.com", ["@mysite.com"])).toBe("Form");
    expect(detectFormTool("other@elsewhere.com", ["@mysite.com"])).toBeNull();
  });
});

describe("parseFormLead", () => {
  it("refuses conflicting addresses without falling back to an unrelated header", () => {
    const one="lee@company.example", two="other@company.example";
    for (const raw of [one+", "+two, one+"\nEmail: "+two,one+"\nYour email: "+two,"notice@typeform.com","invalid"])
      expect(parseFormLead("Email: "+raw,"fallback@company.example").email).toBeNull();
    expect(parseFormLead("Email: "+one+"\nEmail: "+one.toUpperCase()).email).toBe(one);
  });
  it("parses Label: value lines (Webflow / Formspree style)", () => {
    const lead = parseFormLead(
      "You have a new form submission on your Webflow site.\n\nName: Dana Cohen\nEmail: Dana@Example.com\nCompany: Example Ltd\nPhone: +1 415 555 0100\nMessage: We need help with outbound for 3 reps.\n\nView in Webflow",
    );
    expect(lead).toMatchObject({ name: "Dana Cohen", email: "dana@example.com", company: "Example Ltd", phone: "+1 415 555 0100", message: "We need help with outbound for 3 reps." });
  });

  it("parses question / answer line pairs (Typeform / Google Forms style)", () => {
    const lead = parseFormLead("New response\n\nWhat's your name?\nLee Park\nWhat's your email address?\nlee@park.io\nWhat company are you with?\nPark Labs\nHow can we help?\nPricing for teams");
    expect(lead.name).toBe("Lee Park");
    expect(lead.email).toBe("lee@park.io");
    expect(lead.company).toBe("Park Labs");
    expect(lead.message).toBe("Pricing for teams");
  });

  it("parses pipe tables and first/last name fields (Jotform style)", () => {
    const lead = parseFormLead("| First Name | Sam |\n|---|---|\n| Last Name | Rivera |\n| E-mail | sam@rivera.dev |\n| Comments | Call me |");
    expect(lead.name).toBe("Sam Rivera");
    expect(lead.email).toBe("sam@rivera.dev");
    expect(lead.message).toBe("Call me");
  });

  it("parses tab separated rows and falls back to Reply-To for the email", () => {
    const lead = parseFormLead("Full name\tAvi Levi\nOrganization\tLevi & Co", "Avi Levi <avi@levi.co.il>");
    expect(lead.name).toBe("Avi Levi");
    expect(lead.company).toBe("Levi & Co");
    expect(lead.email).toBe("avi@levi.co.il");
  });

  it("does not take the form tool's own address as the lead's email", () => {
    const lead = parseFormLead("Name: X", "notifications@typeform.com");
    expect(lead.email).toBeNull();
  });

  it("skips noise labels", () => {
    const fields = parseFormFields("Subject: New submission\nIP Address: 1.2.3.4\nName: Kim");
    expect(fields).toEqual({ Name: "Kim" });
  });
});
