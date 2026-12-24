/**
 * App\Support\Machines\CloudflareTunnel (app/Support/Machines/CloudflareTunnel.php): a
 * machine's apps served through a Cloudflare Tunnel. cloudflared runs on the machine with
 * the tunnel's token, Cloudflare does HTTPS, and the machine's proxy answers each app's
 * domain over plain HTTP. The daemon does the work (its `tunnel` job); the panel keeps
 * what it reported.
 */
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { Edition } from '@/server/support/Edition';

export interface Tunnel {
    provider: string;
    tunnel_id: string | null;
    state: string;
    plain_http: boolean;
    since: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** PHP's (bool) cast of a decoded JSON value. */
const phpBool = (value: unknown): boolean =>
    Array.isArray(value) ? value.length > 0 : isRecord(value) ? true : !(value === false || value === null || value === undefined || value === 0 || value === '' || value === '0');

export class CloudflareTunnel {
    static readonly KIND = 'tunnel';

    /** Self-hosted installs only, on a daemon that knows the job. */
    static offered(): boolean {
        return Edition.selfHosted();
    }

    static supported(machine: Machine): boolean {
        return DaemonJobQueue.canRunTunnel(machine);
    }

    /** The token from what was pasted: the token itself, or the whole install command, whose last word it is. */
    static tokenFrom(pasted: string): string {
        if (pasted.includes('cloudflared')) {
            const words = pasted.trim().split(/\s+/);

            return words[words.length - 1] ?? '';
        }

        return pasted.replace(/\s+/g, '');
    }

    /**
     * The tunnel's id from its token, or null when it isn't one. A token is
     * base64 JSON with the account (a), the tunnel (t) and its secret (s).
     */
    static tunnelId(token: string): string | null {
        token = token.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
        if (token === '' || Buffer.byteLength(token) > 4096 || !/^[A-Za-z0-9+/=_-]+$/.test(token)) return null;

        // base64_decode($s, true): strict, padding optional.
        const b64 = token.replace(/-/g, '+').replace(/_/g, '/');
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.replace(/=+$/, '').length % 4 === 1) return null;
        let data: unknown;
        try {
            data = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
        } catch {
            return null;
        }
        if (!isRecord(data) || typeof data.a !== 'string' || typeof data.s !== 'string' || typeof data.t !== 'string') return null;

        const id = data.t.toLowerCase();

        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? id : null;
    }

    /** Where DNS for an app on the machine points: the tunnel's own name. */
    static target(machine: Machine): string | null {
        const id = (machine.tunnel as Record<string, unknown> | null)?.tunnel_id ?? null;

        return typeof id === 'string' && id !== '' ? `${id}.cfargotunnel.com` : null;
    }

    static active(machine: Machine): boolean {
        return ((machine.tunnel as Record<string, unknown> | null)?.state ?? null) === 'connected';
    }

    /** The job that's changing the tunnel right now, if any. */
    static async changing(machine: Machine): Promise<DaemonJob | null> {
        const jobs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', CloudflareTunnel.KIND)
            .whereIn('state', ['queued', 'running'])
            .latest()
            .get();

        return jobs.find((job) => !job.isStale()) ?? null;
    }

    /** What the daemon reported when the job finished: kept on the machine. */
    static fromResult(result: Record<string, unknown>): Tunnel | null {
        const tunnel = result.tunnel ?? null;
        if (!isRecord(tunnel) || (tunnel.state ?? null) !== 'connected') return null;
        const id = typeof tunnel.tunnel_id === 'string' ? tunnel.tunnel_id.toLowerCase() : null;

        return {
            provider: 'cloudflare',
            tunnel_id: id !== null && /^[0-9a-f-]{36}$/.test(id) ? id : null,
            state: 'connected',
            plain_http: phpBool(tunnel.plain_http ?? false),
            since: now().toIso8601String(),
        };
    }
}
