/**
 * The self-hosted panel's certificates, tunnel, storage and background processes.
 * Settings › General shows these checks to install admins.
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Http } from '@/server/httpClient';
import { ConnectionException } from '@/server/httpClient/exceptions';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { storagePath } from '@/server/laravel/paths';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Heartbeat } from '@/server/support/Heartbeat';
import { MachineWatcher } from './MachineWatcher';
import { TlsCertificates } from './TlsCertificates';

export type CertificateStatus = 'ok' | 'expiring' | 'expired' | 'local' | 'cloudflare' | 'plain' | 'unreachable' | 'mismatch';

export interface PanelCertificate {
    status: CertificateStatus;
    host: string;
    expiresAt: string | null;
    daysLeft: number | null;
    issuer: string | null;
    checkedAt: string;
}

export interface PanelTunnel {
    status: 'connected' | 'down' | 'unknown';
    connections: number | null;
    checkedAt: string;
}

function parsedUrl(url: string): URL | null {
    try {
        return new URL(url);
    } catch {
        return null;
    }
}

export const PanelHealth = {
    phpClass: 'App\\Support\\Health\\PanelHealth',
    CERTIFICATE: 'panel-health:certificate',
    TUNNEL: 'panel-health:tunnel',
    WARN_DAYS: 14,

    async certificate(fresh = false): Promise<PanelCertificate> {
        if (fresh) await Cache.forget(PanelHealth.CERTIFICATE);
        return (await Cache.remember(PanelHealth.CERTIFICATE, now().addHour(), () => checkCertificate() as never)) as unknown as PanelCertificate;
    },

    async tunnel(fresh = false): Promise<PanelTunnel | null> {
        if (!PanelHealth.behindTunnel()) return null;
        if (fresh) await Cache.forget(PanelHealth.TUNNEL);
        return (await Cache.remember(PanelHealth.TUNNEL, now().addMinute(), () => checkTunnel() as never)) as unknown as PanelTunnel;
    },

    async gateway(fresh = false): Promise<PanelCertificate | { status: 'pending' } | null> {
        if (!config('daemon.install_ready')) return null;
        const address = config('daemon.gateway_host') || parsedUrl(String(config('app.url')))?.hostname || '';
        const probe = String(config('daemon.gateway_probe_host') || '');
        const key = 'panel-health:gateway:' + createHash('sha1').update(`${address}|${probe}`).digest('hex');
        if (!fresh) return (await Cache.get<PanelCertificate>(key)) ?? { status: 'pending' };
        const result = await checkCertificate(`tls://${address}`, true);
        await Cache.put(key, result, now().addHours(2));
        return result;
    },

    async props(prefetch = false) {
        const host = await PanelHealth.host();
        if (!prefetch && host.scheduler?.ok === false) await PanelHealth.warnAdmins('panel.scheduler_stopped');
        return { certificate: await PanelHealth.certificate(), gateway: await PanelHealth.gateway(), tunnel: await PanelHealth.tunnel(), ...host };
    },

    diskUsed(): number | null {
        try {
            const { blocks, bavail } = fs.statfsSync(storagePath());
            return blocks > 0 ? Math.floor((blocks - bavail) * 100 / blocks) : null;
        } catch {
            return null;
        }
    },

    async host() {
        const percent = PanelHealth.diskUsed();
        const scheduler = await Heartbeat.Scheduler.monitoredStatus();
        return {
            disk: { percent, low: percent !== null && percent >= MachineWatcher.DISK_ALERT },
            scheduler,
            worker: scheduler?.ok ? await Heartbeat.Worker.monitoredStatus() : null,
        };
    },

    async checkScheduler(): Promise<void> {
        if (await Cache.add('panel-health:check-scheduler', true, 300) && (await Heartbeat.Scheduler.monitoredStatus())?.ok === false) {
            await PanelHealth.warnAdmins('panel.scheduler_stopped');
        }
    },

    async warnAdmins(action: string, subject: string | null = null, meta: Record<string, unknown> = {}): Promise<void> {
        const key = `panel-health:${action}-warned`;
        await Cache.lock(key + ':writing', 60).get(async () => {
            const admins = await User.query().where('is_admin', true).pluck<number>('id');
            const first = await User.query().min('id');
            if (first != null) admins.push(Number(first));
            for (const workspace of await Workspace.query().whereIn('owner_id', admins).get()) {
                const delivery = `${key}:${workspace.id}`;
                if (!(await Cache.has(delivery)) && await Activity.system(workspace, action, subject, null, meta)) {
                    await Cache.put(delivery, true, now().addDay());
                }
            }
        });
    },

    behindTunnel(): boolean {
        return config('serveros.tunnel') === 'cloudflare';
    },
};

async function checkCertificate(url = String(config('app.url') ?? ''), gateway = false): Promise<PanelCertificate> {
    const parsed = parsedUrl(url);
    const host = parsed?.hostname.replace(/^\[|\]$/g, '') ?? '';
    const port = Number(parsed?.port || 443);
    const result = { host: gateway ? `${parsed?.hostname ?? ''}:${port}` : host, expiresAt: null, daysLeft: null, issuer: null, checkedAt: now().toIso8601String() };

    // Behind a tunnel Cloudflare serves HTTPS and renews it.
    if (!gateway && PanelHealth.behindTunnel()) return { status: 'cloudflare', ...result };
    if (!gateway && (parsed?.protocol !== 'https:' || host === '')) return { status: 'plain', ...result };

    const probe = gateway ? config<string>('daemon.gateway_probe_host') || undefined : undefined;
    const cert = host ? await TlsCertificates.make().fetch(host, port, probe) : null;
    if (cert === null) return { status: 'unreachable', ...result };

    const seconds = cert.expiresAt - now().getTimestamp();
    // Caddy's own authority (local installs) issues certificates for hours at a time and renews them itself.
    let status: CertificateStatus = 'ok';
    if (gateway && !cert.matchesHost) status = 'mismatch';
    else if ((!gateway || seconds > 0) && cert.issuer?.includes('Caddy Local Authority')) status = 'local';
    else if (seconds <= 0) status = 'expired';
    else if (seconds < PanelHealth.WARN_DAYS * 86400) status = 'expiring';

    return {
        ...result,
        status,
        expiresAt: now().setTimestamp(cert.expiresAt).toIso8601String(),
        daysLeft: Math.max(0, Math.trunc(seconds / 86400)),
        issuer: cert.issuer,
    };
}

async function checkTunnel(): Promise<PanelTunnel> {
    const checkedAt = now().toIso8601String();
    let response;
    try {
        // cloudflared's metrics server: 200 once it has a connection to Cloudflare, 503 while it has none.
        response = await Http.timeout(3).connectTimeout(2).acceptJson().get(String(config('serveros.tunnel_ready_url') ?? ''));
    } catch (e) {
        if (e instanceof ConnectionException) return { status: 'unknown', connections: null, checkedAt };
        throw e;
    }
    const connections = response.json('readyConnections');
    if (typeof connections !== 'number' || !Number.isInteger(connections) || ![200, 503].includes(response.status())) {
        return { status: 'unknown', connections: null, checkedAt };
    }

    return { status: response.ok() && connections > 0 ? 'connected' : 'down', connections, checkedAt };
}
