import type { NextConfig } from 'next';

// The repository root is the project root (lang/*.json, resources/, the .env).
const repoRoot = import.meta.dirname;
// Give the deploy catalogue its own module instance, so the shared chunk only contains shared logos.
const iconModule = 'node_modules/simple-icons/index.mjs';

const nextConfig: NextConfig = {
    // Native drivers and node-only packages stay out of the server bundle.
    serverExternalPackages: ['better-sqlite3', 'pg', 'mysql2', 'kysely', 'bcryptjs', 'nodemailer', '@sentry/node'],
    // Laravel URLs have no trailing slash; keep them as they are.
    skipTrailingSlashRedirect: true,
    // Keep the proxy's rewrite to /dispatch on the request's own origin (src/proxy.ts dispatchTarget):
    // normalised, a server bound to 127.0.0.1 proxied every form and API call to `localhost`.
    skipProxyUrlNormalize: true,
    poweredByHeader: false,
    // NEXT_DIST_DIR builds and serves from another folder than .next (a second build next to the
    // usual one; http/assetVersion.ts reads its BUILD_ID from the same place).
    distDir: process.env.NEXT_DIST_DIR || '.next',
    // `npm run typecheck` is the type gate; NEXT_SKIP_TYPECHECK=1 builds while other files are mid-port.
    typescript: { ignoreBuildErrors: process.env.NEXT_SKIP_TYPECHECK === '1' },
    // @inertiajs/core's optional axios adapter: point it at a stub (Inertia uses its own XHR client).
    turbopack: {
        root: repoRoot,
        resolveAlias: {
            axios: './src/ui/lib/noAxios.ts',
            '@/ui/components/workspace/templateMarks': `./${iconModule}?templates`,
        },
    },
    outputFileTracingRoot: repoRoot,
};

export default nextConfig;
