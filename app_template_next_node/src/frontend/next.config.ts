import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

export default function config(phase: string): NextConfig {
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    const backend = new URL(
      process.env.BACKEND_ORIGIN ?? 'http://127.0.0.1:3100',
    );
    return {
      agentRules: false,
      async rewrites() {
        return [
          {
            source: '/api/:path*',
            destination: backend.origin + '/api/:path*',
          },
        ];
      },
    };
  }
  return { agentRules: false, output: 'export', images: { unoptimized: true } };
}
