import publicRoutes from "./website/routes.json";
import type { NextConfig } from "next";

const cspHeader = [
  "default-src 'self'",
  // unsafe-eval is required by Next.js 16 (hot module replacement in dev; some
  // bundler output in prod). unsafe-inline is required by styled-jsx.
  // A nonce-based policy would remove both but needs middleware-level nonce
  // injection - tracked as a future hardening task.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.tryscalar.xyz https://*.clerk.accounts.dev https://challenges.cloudflare.com",
  "worker-src 'self' blob:",
  // Google Fonts (Bitcount Grid Single brand font loaded via globals.css @import).
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  // Allow any https image so scraped company logos / contact photos can render.
  "img-src 'self' data: blob: https:",
  // Manifesto page video is hosted on Cloudinary.
  "media-src 'self' https://res.cloudinary.com",
  // Google Fonts gstatic serves the actual font files.
  "font-src 'self' https://fonts.gstatic.com",
  // UploadThing for file uploads; Stripe JS for payment elements.
  "connect-src 'self' https://*.tryscalar.xyz https://*.clerk.dev https://*.clerk.accounts.dev https://challenges.cloudflare.com https://uploadthing.com https://utfs.io https://api.stripe.com",
  // demo.arcade.software hosts the homepage hero product demo embed.
  "frame-src 'self' https://*.tryscalar.xyz https://*.clerk.dev https://*.clerk.accounts.dev https://challenges.cloudflare.com https://demo.arcade.software https://js.stripe.com",
  // No one frames Scalar, no plugins, and no <base> can repoint relative URLs.
  // form-action is deliberately absent: the OAuth consent form and Admetos
  // sign-out are POSTs that redirect to another origin (the client's
  // redirect_uri, the issuer's end_session_endpoint), which it would block.
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

const nextConfig: NextConfig = {
  devIndicators: false,
  outputFileTracingIncludes: {
    "/api/agent": ["./public/.well-known/agent-skills/*/SKILL.md"],
    "/api/mcp/*": ["./public/.well-known/agent-skills/*/SKILL.md"],
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "blogger.googleusercontent.com" },
      { protocol: "https", hostname: "img.clerk.com" },
      { protocol: "https", hostname: "utfs.io" },
    ],
  },
  // Standard discovery paths -> our metadata handlers (RFC 8414 / RFC 9728).
  // They describe the authorization server under /oauth/* (see docs/OAUTH.md).
  async rewrites() {
    const afterFiles = [
      { source: "/.well-known/skills/:slug/SKILL.md", destination: "/.well-known/agent-skills/:slug/SKILL.md" },
      { source: "/.well-known/oauth-authorization-server", destination: "/oauth/metadata/authorization-server" },
      { source: "/.well-known/oauth-authorization-server/:path*", destination: "/oauth/metadata/authorization-server" },
      // MCP clients read the authorization server's metadata from either discovery path (ADR 0058); both answer the same document.
      { source: "/.well-known/openid-configuration", destination: "/oauth/metadata/authorization-server" },
      { source: "/.well-known/openid-configuration/:path*", destination: "/oauth/metadata/authorization-server" },
      { source: "/.well-known/oauth-protected-resource", destination: "/oauth/metadata/protected-resource" },
      { source: "/.well-known/oauth-protected-resource/:path*", destination: "/oauth/metadata/protected-resource" },
    ];
    // Keep every private route and discovery endpoint in the application.
    const beforeFiles = process.env.SCALAR_ASTRO === "1"
      ? publicRoutes.map(source => ({
          source,
          destination: "/scalar-site/pages" + (source === "/" ? "/index" : source) + ".html",
        }))
      : [];
    // This must take precedence over the checked-in production manifest.
    beforeFiles.push({
      source: "/.well-known/admetos-app.json",
      destination: "/api/auth/admetos/manifest",
    });
    return { beforeFiles, afterFiles, fallback: [] };
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
          // Modern guidance is to disable the legacy XSS auditor (it could
          // introduce vulnerabilities); rely on CSP instead.
          { key: "X-XSS-Protection", value: "0" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Content-Security-Policy",
            value: cspHeader,
          },
          // A cross-origin window cannot script this one; popups Scalar opens
          // (Clerk social sign-in, Stripe) keep working.
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          { key: "X-DNS-Prefetch-Control", value: "on" },
        ],
      },
    ];
  },
};

export default nextConfig;
