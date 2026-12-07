import type { NextConfig } from "next";

/**
 * The only external origins the site loads from are the stats script and
 * the home page ad frame, both on crawlproof.com. Fonts are
 * `next/font/google`, which self-hosts them at build time, so nothing is
 * fetched from Google at run time; the other external URLs in the source are
 * links, not resource loads.
 *
 * `unsafe-inline` is required for scripts and styles because Next injects both
 * inline and this build uses no nonce. It still leaves the policy worth having:
 * an unexpected *origin* cannot serve script, and `object-src 'none'` plus
 * `base-uri 'self'` close the usual injection paths.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://crawlproof.com https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline'",
  // Any https image. The shared @profullstack/footer (0.7.12) shows directory
  // badges from a dozen hosts and adds more over time; an allowlist here blocked
  // 16 of its 18 images on 2026-12-07. Images cannot run script, so this is cheap.
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://crawlproof.com https://pit.world",
  // The home page ad.network unit is an iframe to crawlproof's ad frame.
  "frame-src 'self' https://crawlproof.com",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  // The crawl pass checkout (/crawl/checkout) redirects to CoinPay.
  "form-action 'self' https://coinpayportal.com https://pit.world",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

const nextConfig: NextConfig = {
  // Railway runs one container: standalone bundles the server and only the
  // dependencies it actually imports.
  output: "standalone",
  // The workspace root is two levels up, so tracing has to start there or the
  // library's files are left out of the standalone build.
  outputFileTracingRoot: new URL("../../", import.meta.url).pathname,
  // The database client (pg under @profullstack/libsql-pg) stays out of the
  // bundle and is traced from node_modules into the standalone output.
  serverExternalPackages: ["@profullstack/libsql-pg", "pg"],
  // The blog reads its markdown at request time from content/blog. The tracer
  // only follows imports, so the files have to be named or the standalone
  // image ships an empty blog.
  outputFileTracingIncludes: {
    "/blog": ["./content/blog/**/*"],
    "/blog/[slug]": ["./content/blog/**/*"],
    "/blog/feed.xml": ["./content/blog/**/*"],
    // The cookbook reads its chapters the same way, and the paid PDF is read
    // by the download route from outside public/, so it has to be named too.
    "/book": ["./content/book/*.md"],
    "/book/[slug]": ["./content/book/*.md"],
    "/book/buy": ["./content/book/*.md"],
    "/api/book/download": ["./content/book/dist/book.pdf"],
  },
  poweredByHeader: false,
  reactStrictMode: true,
  images: {
    // The screenshots are local PNGs; no remote loader is needed.
    formats: ["image/avif", "image/webp"],
  },
  async headers() {
    return [
      {
        // The curl installer: shown as text in a browser, never cached stale.
        source: "/install.sh",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "Content-Type", value: "text/plain; charset=utf-8" },
        ],
      },
      {
        source: "/demo.sh",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "Content-Type", value: "text/plain; charset=utf-8" },
        ],
      },
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          // Railway terminates TLS and the site is HTTPS-only.
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-DNS-Prefetch-Control", value: "off" },
          { key: "Content-Security-Policy", value: CSP },
        ],
      },
    ];
  },
};

export default nextConfig;
