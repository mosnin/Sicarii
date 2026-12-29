import type { Metadata } from "next";
import { LegalDoc, L } from "@/components/legal/legal-doc";

export const metadata: Metadata = {
  title: "Privacy Policy | Scalar",
  description: "How Scalar collects, uses, and protects your data.",
};

export default function PrivacyPage() {
  return (
    <LegalDoc
      title="Privacy Policy"
      updated="December 29, 2026"
      intro={
        <>
          This Privacy Policy explains what data Scalar collects, how we use it,
          and the choices you have. You control which people, agents and
          applications can use your workspace. We do not sell your CRM data
          or use it to train models for anyone else.
        </>
      }
      sections={[
        {
          heading: "Who we are",
          body: [
            "Scalar provides the CRM and intelligence service described at tryscalar.xyz. For personal data you store about your own contacts and companies, you are the data controller and we act as your processor; the terms of that relationship are set out in our Data Processing Addendum. For account and billing data we collect about you directly, we are the controller.",
          ],
        },
        {
          heading: "Data we collect",
          bullets: [
            "Admetos Accounts supplies your sign-in identity, organization and membership. Scalar records your account link, session and permissions. For a profile created under the previous login system, Scalar may check whether Clerk verified the address before linking it.",
            "Billing records include your plan, credit use and payments through Stripe or Admetos. A shared wallet also records the approved amount, reservations and receipts. Scalar does not store full card numbers.",
            "Customer Data: the companies, contacts, deals, emails, notes, and agent memory you create or enrich inside Scalar.",
            "We use logs, device and browser information, and product analytics to keep the service reliable. When Admetos monitoring is connected, Scalar reports operation names, timing, outcomes, trace IDs and selected counts. The trace exporter excludes message bodies, customer records and credentials.",
            "If you approve a connected application, Scalar records the account, app, permissions, approval time, use and withdrawal. Workspace admins can review and disconnect workspace approvals. Personal approvals are separate.",
            "Cookies: a small set of cookies needed to sign you in and run the app, described in our Cookie Policy.",
          ],
        },
        {
          heading: "How we use your data",
          bullets: [
            "To provide the service: store your CRM, run discovery and enrichment, operate the agent and MCP surface, and sync email.",
            "We meter usage and settle authorized charges through the payment service connected to your workspace.",
            "To secure the service: detect abuse, enforce rate limits, and protect accounts.",
            "To support you: respond to requests and send essential service notices.",
            "To improve Scalar: understand aggregate usage. We do not use your Customer Data to train models for other customers.",
          ],
        },
        {
          heading: "Enrichment and accuracy",
          body: [
            "When you run discovery or enrichment, Scalar sends the search criteria to the selected provider. Admetos Research can route business contact and company lookups to Treg. Scalar checks the person’s name and organization or role before saving enrichment. A search can consume an approved research budget even when no contact is saved. You can review the receipt before authorizing more work.",
          ],
        },
        {
          heading: "How we share data",
          body: [
            "We use service providers for hosting, authentication, payments, email, background jobs and enrichment. Your workspace can also authorize an app or agent to act on selected records. Admetos routes the permitted context and events to connected services. Review access and destinations with your workspace administrator.",
            "If an administrator enables project graph sharing, Scalar sends pseudonymous project and task references, dependencies, state and revision information to the connected Neo4j database.",
            "We may disclose data if required by law or to protect rights and safety. We do not sell personal data, and we do not share it for cross-context behavioral advertising.",
          ],
        },
        {
          heading: "Where data is stored",
          body: [
            "Scalar uses PostgreSQL with pgvector for CRM and agent memory. Vercel hosts the application. The isolated test deployment uses a separate database and is intended for synthetic data. File uploads are handled by Uploadthing. Data may be processed in the regions those providers operate. We rely on appropriate safeguards for any cross-border transfers.",
          ],
        },
        {
          heading: "Retention",
          body: [
            "We keep Customer Data for as long as your account is active. When you delete a record it is removed from your CRM; when you delete your account, we delete or anonymize your Customer Data within a reasonable period, except where we must retain limited records (for example, billing history) to meet legal obligations.",
          ],
        },
        {
          heading: "Your rights",
          body: [
            "Depending on where you live, you may have the right to access, correct, export, or delete your personal data, and to object to or restrict certain processing. You can export your CRM at any time from the app, and you can reach us to exercise any of these rights. We will not discriminate against you for exercising them.",
          ],
        },
        {
          heading: "Security",
          body: [
            "We protect data with encryption in transit, scoped per-user access so one account can never read another's records, ownership checks on every operation (UI, API, and agent), per-user API keys, and rate limiting. No system is perfectly secure, but security is built into how the service is constructed, not bolted on. More detail lives on our Security page.",
          ],
        },
        {
          heading: "Children",
          body: [
            "Scalar is not directed to children and is intended for users 18 and older. We do not knowingly collect personal data from children.",
          ],
        },
        {
          heading: "Changes and contact",
          body: [
            <>
              We will update this policy as the service and the law evolve, and
              we will change the date above when we do. For any privacy request
              or question, email{" "}
              <L href="mailto:hello@tryscalar.xyz">hello@tryscalar.xyz</L>.
            </>,
          ],
        },
      ]}
      related={[
        { label: "Cookie Policy", href: "/cookies" },
        { label: "Subprocessors", href: "/subprocessors" },
        { label: "Data Processing Addendum", href: "/dpa" },
        { label: "Security", href: "/security" },
      ]}
    />
  );
}
