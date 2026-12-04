/**
 * App\Support\DaemonUpdates (app/Support/DaemonUpdates.php): offering machines the newest
 * daemon release (a `self_update` control through the gateway), and comparing versions.
 *
 *   await DaemonUpdates.make().push('amd64');   // app(DaemonUpdates::class)->push('amd64')
 *   DaemonUpdates.newer('v0.1.1', 'v0.1.1-pre.4');   // true
 *
 * push() offers it to machines on automatic updates; machines on `approve` are told about
 * (DaemonUpdateNotices::waiting), and install() sends an approved one.
 */
import { app } from '@/server/laravel/container';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonGatewayClient } from '@/server/support/DaemonGatewayClient';
import { DaemonUpdateNotices } from '@/server/support/Machines/DaemonUpdateNotices';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

/** PHP ctype_digit: a non-empty string of ASCII digits. */
function ctypeDigit(s: string): boolean {
    return /^[0-9]+$/.test(s);
}

/** PHP's (int) cast of a version part. */
function intPart(s: string): number {
    const m = /^\s*[+-]?\d+/.exec(s);
    return m ? Number(m[0]) : 0;
}

function spaceship(a: number | boolean | string, b: number | boolean | string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** PHP strcmp's sign (byte order). */
function strcmp(a: string, b: string): number {
    return Math.sign(Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

function compare(a: string, b: string): number {
    const split = (v: string): [string, string | null] => {
        const s = v.replace(/^v+/, '');
        const at = s.indexOf('-');
        return at === -1 ? [s, null] : [s.slice(0, at), s.slice(at + 1)];
    };
    const [coreA, preA] = split(a);
    const [coreB, preB] = split(b);

    const partsA = coreA.split('.').map(intPart);
    const partsB = coreB.split('.').map(intPart);
    for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
        if ((partsA[i] ?? 0) !== (partsB[i] ?? 0)) {
            return spaceship(partsA[i] ?? 0, partsB[i] ?? 0);
        }
    }

    if (preA === null || preB === null) {
        return spaceship(preA === null, preB === null);
    }
    const idsA = preA.split('.');
    const idsB = preB.split('.');
    for (let i = 0; i < Math.max(idsA.length, idsB.length); i++) {
        if (idsA[i] === undefined || idsB[i] === undefined) {
            return spaceship(idsA[i] !== undefined, idsB[i] !== undefined);
        }
        const order = ctypeDigit(idsA[i]) && ctypeDigit(idsB[i]) ? spaceship(intPart(idsA[i]), intPart(idsB[i])) : strcmp(idsA[i], idsB[i]);
        if (order !== 0) {
            return spaceship(order, 0);
        }
    }

    return 0;
}

export interface PushResult {
    offered: string[];
    failed: Record<string, string>;
    waiting: string[];
}

/** DaemonRelease::arch() of the machine's reported architecture. */
function archOf(machine: Machine): string | null {
    const arch = (machine.facts as Record<string, unknown> | null)?.arch ?? '';
    return DaemonRelease.arch(typeof arch === 'string' ? arch : String(arch));
}

function selfUpdate(release: DaemonRelease, approved: boolean): Record<string, unknown> {
    const candidate = release.toCandidate();
    return {
        type: 'self_update',
        version: candidate.version,
        url: candidate.url,
        sha256: candidate.sha256,
        signature: candidate.signature,
        channel: candidate.channel,
        min_from: candidate.min_from,
        approved,
    };
}

export class DaemonUpdates {
    static readonly phpClass = 'App\\Support\\DaemonUpdates';

    constructor(
        private readonly gateway: DaemonGatewayClient = app.make<DaemonGatewayClient>('App\\Support\\DaemonGatewayClient', () => new DaemonGatewayClient()),
        private readonly notices: DaemonUpdateNotices = app.make<DaemonUpdateNotices>('App\\Support\\Machines\\DaemonUpdateNotices', () => new DaemonUpdateNotices()),
    ) {}

    /** app(DaemonUpdates::class): a test can bind a fake under the PHP class name. */
    static make(): DaemonUpdates {
        return app.make<DaemonUpdates>(DaemonUpdates.phpClass, () => new DaemonUpdates());
    }

    async push(arch: string | null = null): Promise<PushResult> {
        const offered: string[] = [];
        const failed: Record<string, string> = {};
        const waiting = new Map<number, { release: DaemonRelease; machines: Machine[] }>();

        for (const machine of await Machine.query().whereNotNull('uid').whereNull('disconnected_at').get()) {
            const machineArch = archOf(machine);
            if (!machine.isOnline() || machineArch === null || (arch !== null && machineArch !== arch)) continue;
            const updates = (await MachinePolicies.for(machine)).updates;
            if (updates !== 'automatic') {
                if (updates === 'approve') {
                    const release = await DaemonRelease.latest('stable', machineArch);
                    if (release !== null && DaemonUpdates.newer(release.version, machine.daemon_version ?? null)) {
                        if (!waiting.has(machine.workspace_id)) waiting.set(machine.workspace_id, { release, machines: [] });
                        waiting.get(machine.workspace_id)!.machines.push(machine);
                    }
                }
                continue;
            }
            const release = await DaemonRelease.latest('stable', machineArch);
            if (release === null || !DaemonUpdates.newer(release.version, machine.daemon_version ?? null)) continue;

            try {
                await this.gateway.control(machine, selfUpdate(release, false));
                offered.push(machine.name);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                failed[machine.name] = e.message;
            }
        }

        for (const wait of waiting.values()) {
            await this.notices.waiting(await wait.machines[0].related<Workspace>('workspace'), wait.release, wait.machines);
        }

        return { offered, failed, waiting: [...waiting.values()].flatMap((wait) => wait.machines.map((machine) => machine.name)) };
    }

    static async available(machine: Machine): Promise<DaemonRelease | null> {
        const arch = archOf(machine);
        if (arch === null) return null;

        const policy = await MachinePolicies.for(machine);
        if (policy.updates === 'pinned' && policy.pinned_version != null) {
            const pinned = await DaemonRelease.query().where('version', policy.pinned_version).where('arch', arch).first();
            const strip = (v: string) => v.replace(/^v+/, '');

            return pinned !== null && strip(pinned.version) !== strip(String(machine.daemon_version ?? '')) ? pinned : null;
        }

        const release = await DaemonRelease.latest('stable', arch);

        return release !== null && DaemonUpdates.newer(release.version, machine.daemon_version ?? null) ? release : null;
    }

    /** @throws RuntimeException */
    async install(machine: Machine): Promise<DaemonRelease> {
        const release = await DaemonUpdates.available(machine);
        if (release === null) throw new RuntimeException('This machine already runs the newest release.');
        await this.gateway.control(machine, selfUpdate(release, true));

        return release;
    }

    static newer(release: string, running: string | null): boolean {
        return running === null || running === '' || compare(release, running) > 0;
    }
}
