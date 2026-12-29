import { registrationOrigin, SALES_PREVIEW } from "@/lib/deployment";
import published from "../../../../../../public/.well-known/admetos-app.json";

// The same reviewed contract as production, owned by an independent Accounts
// instance. Never derive a login, logout, webhook or tool URL from a Request.
export const dynamic = "force-dynamic";

function previewManifest() {
  const app = structuredClone(published);
  function local(url: string) {
    // Preserve object templates, including the literal {id} and fragment.
    if (new URL(url).origin !== published.homepage || !url.startsWith(published.homepage + "/"))
      throw new Error("Unexpected service origin in the Scalar manifest");
    return SALES_PREVIEW + url.slice(published.homepage.length);
  }

  app.name = "Scalar Preview";
  app.description = "Isolated sales preview. Register only with the preview Accounts service.";
  app.homepage = SALES_PREVIEW;
  app.publisher.url = SALES_PREVIEW;
  app.auth.redirectUris = app.auth.redirectUris.map(local);
  app.auth.postLogoutRedirectUris = app.auth.postLogoutRedirectUris.map(local);
  app.auth.backchannelLogoutUri = local(app.auth.backchannelLogoutUri);
  app.mcp.url = local(app.mcp.url);
  for (const row of app.events.subscribes) row.endpoint = local(row.endpoint);
  for (const row of app.objects) row.url = local(row.url);
  return app;
}

export function GET() {
  const target = registrationOrigin(process.env, published.homepage);
  const headers = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
  if (!target) return Response.json({ error: "Check the registered site origin." }, { status: 503, headers });
  const app = target === SALES_PREVIEW ? previewManifest() : published;
  return new Response(JSON.stringify(app, null, 2) + "\n", { headers });
}
