import type { Metadata } from "next";
import { LegalDoc } from "@/components/legal/legal-doc";

export const metadata: Metadata = {
  title: "Subprocessors | Scalar",
  description: "The third-party services Scalar uses to run the product.",
};

export default function SubprocessorsPage() {
  return (
    <LegalDoc
      title="Subprocessors"
      updated="December 29, 2026"
      intro={
        <>
          To run Scalar we rely on a focused set of trusted providers. Each
          processes data only to deliver part of the service and is bound to
          protect it. We list them here in the open so you always know who
          touches your data. This page is referenced by our Data Processing
          Addendum.
        </>
      }
      sections={[
        {
          heading: "Infrastructure",
          bullets: [
            "Vercel: application hosting and serverless compute.",
            "Supabase provides managed PostgreSQL storage and vector memory for installations connected to it.",
            "Neon hosts the separate Scalar rehearsal database. Use only synthetic data in that environment.",
            "Cloudflare hosts the Admetos telemetry receiver and handles domain registration for approved mailbox requests.",
            "Upstash: rate limiting and ephemeral queues.",
            "Inngest: scheduled and background jobs (intent monitors and research runs).",
            "Uploadthing: file uploads.",
          ],
        },
        {
          heading: "Identity and payments",
          bullets: [
            "Admetos Accounts confirms identity and workspace membership. Admetos handles access decisions, shared spending and cross-product coordination.",
            "Clerk can confirm verified addresses on older profiles during account linking.",
            "Stripe: subscription billing and payment processing.",
          ],
        },
        {
          heading: "Intelligence and data providers",
          body: [
            "These power discovery, enrichment, and research. Scalar orchestrates them, applies its accuracy rule, and writes only verified results into your CRM. We orchestrate providers; we do not sell data.",
          ],
          bullets: [
            "Admetos Research routes selected people and company searches to Treg for sourcing and enrichment.",
            "A workspace can connect its own Neo4j database for a pseudonymous project and task graph.",
            "Exa: prospecting and intent discovery.",
            "Explorium: company firmographics and people data.",
            "Pipe0: contact enrichment (work email and phone).",
            "Bright Data: web search and structured extraction.",
            "Tavily: web search and crawl.",
            "Linkup: sourced deep research.",
            "AgentMail provides managed inboxes and message threads. Workspaces can also connect Gmail or Microsoft 365 for mail.",
            "OpenAI: the model behind the built-in agent and the small model that refines noisy results.",
          ],
        },
        {
          heading: "Changes to this list",
          body: [
            "We update this page when we add or remove a subprocessor. If you have a data processing agreement with us that requires advance notice of changes, we will provide it as agreed.",
          ],
        },
      ]}
      related={[
        { label: "Data Processing Addendum", href: "/dpa" },
        { label: "Privacy Policy", href: "/privacy" },
        { label: "Security", href: "/security" },
      ]}
    />
  );
}
