/**
 * Inertia\Middleware::version(): the asset version a page carries and an Inertia visit sends
 * back (X-Inertia-Version). A visit from a page built with other assets gets a 409 and a full
 * reload, so a deploy reaches open tabs on their next click.
 *
 * Laravel hashed ASSET_URL, else the Vite manifest. Here: ASSET_URL, else
 * INERTIA_ASSET_VERSION / NEXT_DEPLOYMENT_ID when set, else the production build's
 * `.next/BUILD_ID` (NEXT_DIST_DIR when the build went elsewhere). The dev server and tests
 * have no build, so the version is null (as Laravel without a manifest).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '@/server/laravel/config';

const hash = (value: string): string => crypto.createHash('md5').update(value).digest('hex');

let built: { value: string | null } | null = null;

/** Tests: override the build's version (undefined goes back to reading it). */
let override: { value: string | null } | null = null;

export function setAssetVersion(value: string | null | undefined): void {
    override = value === undefined ? null : { value };
    built = null;
}

function buildVersion(): string | null {
    if (built) return built.value;
    let value: string | null = null;
    const explicit = process.env.INERTIA_ASSET_VERSION || process.env.NEXT_DEPLOYMENT_ID;
    if (explicit) {
        value = hash(explicit);
    } else if (process.env.NODE_ENV === 'production') {
        try {
            const id = fs.readFileSync(path.join(/*turbopackIgnore: true*/ process.cwd(), process.env.NEXT_DIST_DIR || '.next', 'BUILD_ID'), 'utf8').trim();
            value = id === '' ? null : hash(id);
        } catch {
            value = null;
        }
    }
    built = { value };
    return value;
}

export function assetVersion(): string | null {
    if (override) return override.value;
    const assetUrl = config('app.asset_url');
    if (typeof assetUrl === 'string' && assetUrl !== '') return hash(assetUrl);
    return buildVersion();
}
