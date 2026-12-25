const apiBaseUrl =
  process.env.NEXT_PUBLIC_API_BASE_URL ??
  process.env.VITE_API_BASE_URL ??
  'https://api.afuchat.com/afucloud';

// AfuCloud publishes as a static site: a plain `next build` writes `out/`, which
// the AfuCloud hosting pipeline uploads. The Cloudflare Worker deploy needs a
// server build, so `build:cloudflare` opts out with NEXT_SERVER_BUILD=1.
//
// Keep the `output: 'export'` literal spelled out in this file: the hosting API
// greps the Next config for it before it accepts a Next.js site.
const serverBuild = process.env.NEXT_SERVER_BUILD === '1';

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(serverBuild ? {} : { output: 'export' }),
  reactStrictMode: true,
  transpilePackages: ['@workspace/api-client-react'],
  ...(apiBaseUrl ? { env: { NEXT_PUBLIC_API_BASE_URL: apiBaseUrl } } : {}),
};

export default nextConfig;
