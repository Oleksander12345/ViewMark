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
};

export default nextConfig;
