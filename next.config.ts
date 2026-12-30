import type { NextConfig } from "next";
import path from "path";

const SECURITY_HEADERS = [
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
];

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: false,
  // The server has ~8 GB RAM shared with the running app; the in-build TypeScript check
  // needs 4–8 GB on its own and got the build worker OOM-killed (SIGKILL). Type-check
  // separately with `npm run typecheck` before deploying instead.
  typescript: { ignoreBuildErrors: true },
  // One build worker instead of one per CPU — lower peak memory during "Collecting page data".
  experimental: { cpus: 1 },
  // geoip-lite loads its .dat files from a path relative to its own __dirname at
  // runtime (fs.readFileSync) — bundling it rewrites that path and breaks the lookup,
  // so it must stay a normal require() against the real node_modules copy instead.
  // pdfkit (HR › Payroll emailed payslips) reads its built-in font metrics (js/data/*.afm) the
  // same way, so it stays external too — and its data folder is traced in explicitly below.
  serverExternalPackages: ['geoip-lite', 'pdfkit'],
  outputFileTracingIncludes: {
    '/api/agents/[id]/agreement': ['./src/templates/agent-agreement/**/*', './public/signature-marc.png'],
    '/api/hr/payroll/periods/[id]/email-payslips': ['./node_modules/pdfkit/js/data/**/*', './public/brand/samara-yachting-logo-dark.png'],
  },
  images: {
    // Lets next/image resize/compress media-kit photos on the fly instead of shipping
    // the original upload to every grid thumbnail — the stored file itself is untouched.
    // files.samarayachting.com is Cloudflare R2 served via our Worker (cloudflare/r2-files-worker.js);
    // *.r2.dev is the old R2 public host (ISP-blocked in Indonesia, kept for any un-migrated URL);
    // the vercel-storage.com pattern is kept for any file a tenant hasn't been migrated off Vercel Blob yet.
    remotePatterns: [
      { protocol: 'https', hostname: 'files.samarayachting.com' },
      { protocol: 'https', hostname: '*.r2.dev' },
      { protocol: 'https', hostname: '*.public.blob.vercel-storage.com' },
    ],
  },
  async rewrites() {
    return [
      // Marketing Intelligence dashboard is a standalone static page (own styles, d3, no React)
      // so the ERP layout and Tailwind don't touch it — see public/marketing-dashboard.
      { source: '/marketing-dashboard', destination: '/marketing-dashboard/index.html' },
    ];
  },
  async headers() {
    return [
      {
        // Public trip calendar is designed to be embedded on the marketing site — exempt
        // it from X-Frame-Options/framing restrictions (it carries no sensitive data).
        source: '/((?!kalender).*)',
        headers: SECURITY_HEADERS,
      },
    ];
  },
  // Turbopack (Next.js 16 default): alias canvas/encoding to empty module
  // so pdfjs-dist doesn't pull in Node-only native addons into the browser bundle.
  turbopack: {
    root: path.join(__dirname),
    resolveAlias: {
      canvas:   { browser: './src/lib/empty-module.ts' },
      encoding: { browser: './src/lib/empty-module.ts' },
    },
  },
  // Webpack fallback (when building with --webpack flag)
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.alias = {
        ...config.resolve.alias,
        canvas: false,
        encoding: false,
      }
    }
    return config
  },
};

export default nextConfig;
