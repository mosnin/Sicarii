import { ConnectView } from "@/components/settings/connect-view";

export const dynamic = "force-dynamic";

// Moment 4, the handshake: connect an agent over MCP and watch its first call land.
export default function ConnectPage() {
  return (
    <div className="mx-auto max-w-3xl pb-12">
      {/* The view header shows the title; kept here for assistive tech. */}
      <div className="sr-only">
        <h1>Connect your agent</h1>
        <p>Point your agent at Scalar over MCP. This page tells you when its first call lands.</p>
      </div>
      <ConnectView />
    </div>
  );
}
