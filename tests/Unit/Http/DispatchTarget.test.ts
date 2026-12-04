/**
 * The proxy's rewrite to /dispatch stays on the request's own origin. Found by the upgrade
 * simulation (port/scripts/upgrade-sim.sh): with `next start -H 127.0.0.1` (the usual way to keep
 * the panel behind a reverse proxy), Next's URL normalising turned the target's host into
 * `localhost`, the rewrite counted as external, and every form and API call failed with 500.
 */
import { describe, expect, it } from 'vitest';
import { dispatchTarget } from '@/dispatchTarget';
import nextConfig from '../../../next.config';

describe('dispatch target', () => {
    it('keeps an IP host as it is, with the path under /dispatch and the query', () => {
        expect(dispatchTarget('http://127.0.0.1:3530/api/v1/workspace?x=1', '/dispatch').toString()).toBe('http://127.0.0.1:3530/dispatch/api/v1/workspace?x=1');
        expect(dispatchTarget('http://[::1]:3530/acme/mcp', '/dispatch').toString()).toBe('http://[::1]:3530/dispatch/acme/mcp');
    });

    it('maps the root to the prefix alone', () => {
        expect(dispatchTarget('http://localhost:3000/', '/dispatch').toString()).toBe('http://localhost:3000/dispatch');
    });

    it('needs Next to leave the rewrite URL alone', () => {
        expect(nextConfig.skipProxyUrlNormalize).toBe(true);
    });
});
