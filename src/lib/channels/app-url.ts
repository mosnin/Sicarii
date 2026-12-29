// The public base URL of this deployment, for links Scalar hands out (the MCP
// URL, the Twilio inbound webhook URL). No trailing slash.

export function appBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || "https://www.tryscalar.xyz").replace(/\/+$/, "");
}
