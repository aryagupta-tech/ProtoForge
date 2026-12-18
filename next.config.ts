import type { NextConfig } from 'next'

// The UI is served by Next; all /api/* traffic is proxied to the Hono API server
// (server/index.ts), which owns long-running pipeline jobs and SSE streams.
const API_ORIGIN = process.env.API_ORIGIN ?? 'http://127.0.0.1:8787'

const nextConfig: NextConfig = {
  devIndicators: false,
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_ORIGIN}/api/:path*` }]
  },
  // Don't gzip-buffer proxied SSE responses.
  compress: false,
}

export default nextConfig
