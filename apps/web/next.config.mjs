/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep the workspace packages transpiled by Next so source files (ESM/TS) work.
  transpilePackages: [
    '@viewmark/contracts',
    '@viewmark/shared',
    '@viewmark/viewer-core',
  ],
  experimental: {
    // Allow importing from workspace packages outside apps/web during dev.
    externalDir: true,
  },
  /**
   * Same-origin proxy for the API so the session cookie set by the API
   * server is automatically scoped to the same hostname the browser sees.
   * Without this, web (`:3000`) and API (`:4000`) would be cross-origin and
   * the cookie would need `SameSite=None; Secure` (plus CORS gymnastics)
   * to flow on every fetch. With the proxy:
   *
   *   `/api/auth/login`  →  http://localhost:4000/auth/login  (or VIEWMARK_API_URL)
   *
   * Override `VIEWMARK_API_URL` to point at a different API host (e.g. a
   * production deployment). `NEXT_PUBLIC_API_URL` is also honoured for
   * backwards compatibility with existing dev configs.
   */
  async rewrites() {
    const apiUrl =
      process.env.VIEWMARK_API_URL ??
      process.env.NEXT_PUBLIC_API_URL ??
      'http://localhost:4000';
    return [
      { source: '/api/:path*', destination: `${apiUrl}/:path*` },
    ];
  },
};

export default nextConfig;
