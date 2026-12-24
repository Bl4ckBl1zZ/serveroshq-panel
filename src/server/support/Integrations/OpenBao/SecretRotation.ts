/**
 * App\Support\Integrations\OpenBao\SecretRotation (app/Support/Integrations/OpenBao/SecretRotation.php):
 * which version of the secrets its settings point at an app runs with. A deploy notes each
 * secret's version as it's sent (the secret.read activity entry), and a deploy that succeeds
 * makes those the versions the app runs with. The check reads metadata only.
 *
 * What an account's apps run with is kept in its settings under `apps`, by machine and
 * service: `job`, the deploy those came from, `versions` (secret path to version), `created`
 * (creation times), `newer` (changed versions) and `gone`, the secrets whose newest version
 * can't be read, each with that version and why (deleted, destroyed, or missing: no such
 * secret any more, version 0). Every write to `apps` happens with the account's row locked,
 * reading it again first.
 */
import { isDeepStrictEqual } from 'node:util';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { Machine } from '@/server/models/Machine';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { SecretMetadata } from './OpenBaoClient';
import { OpenBaoProvider } from './OpenBaoProvider';
import { SecretReferences } from './SecretReferences';

type Bag = Record<string, unknown>;
type Gone = { version: number; reason: string | null };
export type RotationApp = { machine: number; service: string; job: string | null; versions: Record<string, number>; newer: Record<string, number>; created?: Record<string, string>; gone?: Record<string, Gone> };
type Apps = Record<string, RotationApp>;

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

function createdAt(value: unknown): Record<string, string> {
    return Object.fromEntries(Object.entries(isRecord(value) ? value : {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''));
}

/**
 * Secret path to the version that can't be read and why, from whatever was kept. One kept as
 * only its version, before the why was, has no reason.
 */
function goneOf(kept: unknown): Record<string, Gone> {
    const out: Record<string, Gone> = {};
    for (const [path, gone] of Object.entries(isRecord(kept) ? kept : {})) {
        if (Number.isInteger(gone)) out[path] = { version: gone as number, reason: null };
        else if (isRecord(gone) && Number.isInteger(gone.version)) out[path] = { version: gone.version as number, reason: typeof gone.reason === 'string' ? gone.reason : null };
    }

    return out;
}

/** A time in microseconds (Date.parse alone stops at milliseconds), or NaN when it isn't one. */
function micros(time: string): number {
    const fraction = /:\d{2}\.(\d+)/.exec(time)?.[1] ?? '';

    return Date.parse(time.replace(/(:\d{2})\.\d+/, '$1')) * 1000 + Number(fraction.slice(0, 6).padEnd(6, '0'));
}

/**
 * How two creation times compare (below 0 when `a` is earlier, 0 when they're the same
 * moment), as times: OpenBao can write the same moment with another offset or number of
 * fractional digits. As text only when one isn't a time at all.
 */
function madeOrder(a: string, b: string): number {
    const order = micros(a) - micros(b);

    return Number.isNaN(order) ? Number(a > b) - Number(a < b) : order;
}

export const SecretRotation = {
    /**
     * A deploy finished. When it succeeded it's what the app runs now: the account it read its
     * secrets from keeps their versions, and every other account forgets the app, as every
     * account does when it read none.
     */
    async deployed(job: DaemonJob): Promise<void> {
        if (job.kind !== 'deploy' || job.state !== 'succeeded' || job.service === null) return;
        const workspace = (await job.related<Machine | null>('machine'))?.workspace_id ?? null;
        if (workspace === null) return;
        const accounts: Integration[] = await Integration.query().where('workspace_id', workspace).where('provider', 'openbao').orderBy('id').get();
        if (accounts.length === 0) return;
        let entry: RotationApp | null = null;
        let from: unknown = null;
        const command = isRecord(job.command) ? job.command : {};
        const spec = isRecord(command.job) ? command.job : {};
        const env = Array.isArray(spec.env) ? { ...spec.env } : isRecord(spec.env) ? spec.env : {};
        const references = Object.values(env).filter((value) => typeof value === 'string' && value.startsWith(SecretReferences.SCHEME));
        if (references.length > 0) {
            // where('meta->job', id): read here, the same entry on every database. The entry is
            // written as the job is sent, so never before the job was made.
            let reads = Activity.query().where('workspace_id', workspace).where('action', 'secret.read');
            if (job.created_at !== null) reads = reads.where('created_at', '>=', job.created_at);
            const read = (await reads.orderByDesc('id').get()).find((entry) => isRecord(entry.meta) && entry.meta.job === job.id) ?? null;
            // A quick deploy can finish before its read is recorded. The sender retries once the read is written.
            if (read === null) return;
            const meta = isRecord(read.meta) ? read.meta : {};
            const versions = SecretRotation.versions(meta.versions ?? null);
            if (Object.keys(versions).length > 0) {
                const created = createdAt(meta.created);
                from = meta.integration ?? null;
                entry = { machine: job.machine_id, service: job.service, job: job.id, versions, ...(Object.keys(created).length ? { created } : {}), newer: {} };
            }
        }
        const key = job.machine_id + ':' + job.service;
        for (const account of accounts) {
            const id = account.id;
            await SecretRotation.change(id, async (apps) => {
                // Check under the lock, so a late report cannot undo a later deploy or a rotation check.
                if (apps[key]?.job === job.id || await DaemonJob.query().where('machine_id', job.machine_id).where('service', job.service)
                    .whereIn('kind', ['deploy', 'rollback']).where('state', 'succeeded').whereKeyNot(job.id)
                    .where('finished_at', '>', (job.finished_at ?? now()).format(DaemonJob.dateFormat)).exists()) return apps;
                if (entry !== null && id === from) {
                    apps[key] = entry;
                } else {
                    delete apps[key];
                }

                return apps;
            });
        }
    },

    /** Hold the settings lock only while applying the metadata sampled from OpenBao. */
    async change(id: number, change: (apps: Apps) => Promise<Apps>, asked?: number): Promise<void> {
        await Integration.changeSettings(id, async (integration) => {
            const settings = integration.settings ?? {};
            if (asked !== undefined && Number(settings.checked) > asked) return settings;
            const apps = SecretRotation.apps(integration);
            const changed = await change(structuredClone(apps));

            return { ...settings, ...(isDeepStrictEqual(changed, apps) ? {} : { apps: changed }), ...(asked === undefined ? {} : { checked: asked }) };
        });
    },

    async waiting(integration: Integration) {
        const out = [];
        for (const app of Object.values(SecretRotation.apps(integration))) {
            const secrets = Object.keys(app.newer);
            if (!secrets.length) continue;
            const machine = await Machine.query().where('workspace_id', integration.workspace_id).find(app.machine);
            if (machine) out.push({ service: app.service, machine: machine.name, secrets });
        }

        return out;
    },

    /**
     * What the app's page says about its secrets: the ones newer in OpenBao than it was
     * deployed with, and the ones that can't be read there any more. Only when what's kept is
     * for `live`, the job that's live, since after a rollback or a newer deploy it's about
     * another release. Null for an app with no setting that points at OpenBao.
     *
     * `env` is the live deploy's settings.
     */
    async forApp(machine: Machine, service: string, env: Bag, live: string): Promise<{ newer: string[]; gone: string[]; account: string | null } | null> {
        try {
            if (!Object.keys(SecretReferences.in(env)).length) return null;
        } catch (e) {
            if (e instanceof RuntimeException) return null;
            throw e;
        }
        let newer: string[] = [];
        let gone: string[] = [];
        let account: string | null = null;
        const accounts: Integration[] = await Integration.query().where('workspace_id', machine.workspace_id).where('provider', 'openbao').orderBy('id').get();
        for (const integration of accounts) {
            const app = SecretRotation.apps(integration)[machine.id + ':' + service];
            if (!app) continue;
            account = integration.label;
            if (app.job === live) [newer, gone] = [Object.keys(app.newer), Object.keys(app.gone ?? {})];
        }

        return { newer, gone, account };
    },

    async check(integration: Integration): Promise<number> {
        const sampled = SecretRotation.apps(integration);
        if (!Object.keys(sampled).length) return 0;
        const asked = (performance.timeOrigin + performance.now()) / 1000;
        const http = OpenBaoProvider.plainHttp(integration);
        const metadata = new Map<string, SecretMetadata | null>();
        if (!http) {
            const [client, signedIn] = await SecretReferences.signIn(integration);
            try {
                for (const app of Object.values(sampled)) {
                    for (const path of Object.keys(app.versions)) {
                        if (!metadata.has(path)) metadata.set(path, await SecretReferences.metadataOf(client, String(integration.meta?.mount ?? ''), path));
                    }
                }
            } finally {
                if (signedIn) await client.revokeSelf();
            }
        }

        const unknown = new Set<string>();
        let twice: string[] = [];
        const notices: { action: string; machine: Machine; service: string; secrets: string[]; reason?: string }[] = [];
        let waiting = 0;
        let applied = false;
        await SecretRotation.change(integration.id, async (apps) => {
            applied = true;
            for (const [key, app] of Object.entries(apps)) {
                const machine = await Machine.query().where('workspace_id', integration.workspace_id).find(app.machine);
                if (!machine) {
                    delete apps[key];
                    continue;
                }
                // Compare only the deploy sampled. Another deploy may have landed during the metadata requests.
                if (sampled[key]?.job !== app.job) {
                    if (Object.keys(app.newer).length) waiting++;
                    continue;
                }
                const grown: string[] = [];
                const gone: Record<string, string[]> = {};
                for (const [path, version] of Object.entries(app.versions)) {
                    const current = metadata.get(path);
                    if (!current) {
                        unknown.add(path);
                        continue;
                    }
                    const created = app.created?.[path];
                    if (current.version > 0 && created && current.created && madeOrder(current.created, created) !== 0) {
                        // A recreated secret starts at version 1 again.
                        if (madeOrder(current.created, created) < 0) continue;
                        app.versions[path] = 0;
                        app.created![path] = current.created;
                        delete app.newer[path];
                    } else if (current.version > 0 && current.version < Math.max(version, app.newer[path] ?? 0, app.gone?.[path]?.version ?? 0)) {
                        continue;
                    }
                    if (!current.readable) {
                        delete app.newer[path];
                        // Said once for each version and why (deleted, then destroyed, is said twice), and deploying
                        // again would fail until one can be read. One kept before the why was (no reason) was said
                        // already, so it only takes the why.
                        const reason = current.version === 0 ? 'missing' : current.destroyed ? 'destroyed' : 'deleted';
                        const kept = app.gone?.[path];
                        if (!kept || kept.version !== current.version || (kept.reason !== null && kept.reason !== reason)) (gone[reason] ??= []).push(path);
                        (app.gone ??= {})[path] = { version: current.version, reason };
                        continue;
                    }
                    delete app.gone?.[path];
                    if (current.version <= app.versions[path]) delete app.newer[path];
                    else if (current.version !== app.newer[path]) {
                        grown.push(path);
                        app.newer[path] = current.version;
                    }
                }
                if (app.gone && !Object.keys(app.gone).length) delete app.gone;
                if (grown.length) notices.push({ action: 'secret.changed', machine, service: app.service, secrets: grown });
                // One entry for each reason (deleted, destroyed, or no such secret: missing), so each says what happened.
                for (const [reason, secrets] of Object.entries(gone)) notices.push({ action: 'secret.unreadable', machine, service: app.service, secrets, reason });
                if (Object.keys(app.newer).length) waiting++;
            }
            // The secrets this check missed, kept here so a check that started later and read them (an empty list)
            // isn't undone by this one: under the account's lock, and only when this check is applied.
            const missed = 'openbao:missed:' + integration.id;
            const before = await Cache.get(missed);
            twice = [...unknown].filter((path) => Array.isArray(before) && before.includes(path));
            await Cache.put(missed, [...unknown], 7 * 86400);

            return apps;
        }, asked);
        if (!applied) {
            const kept = await Integration.query().find(integration.id);
            return kept ? (await SecretRotation.waiting(kept)).length : 0;
        }
        for (const { action, machine, service, secrets, reason } of notices) {
            try {
                await Activity.system(integration.workspace_id, action, service, machine, { integration: integration.id, account: integration.label, secrets, ...(reason === undefined ? {} : { reason }) });
            } catch (e) {
                report(e);
            }
        }
        // Said once a day per account, and only for a secret this check and the one before both missed, so one slow
        // answer says nothing; a read resets it. A write that fails gives the day's slot back, so the next check says it.
        const slot = 'openbao:unchecked:' + integration.id;
        if (twice.length && await Cache.add(slot, true, 86400)) {
            let said = null;
            try {
                said = await Activity.system(integration.workspace_id, 'secret.unchecked', integration.label, null, { integration: integration.id, secrets: twice, ...(http ? { http } : {}) });
            } catch (e) {
                report(e);
            }
            if (!said) await Cache.forget(slot);
        }

        return waiting;
    },

    /** What an account's apps run with, from whatever was kept. */
    apps(integration: Integration): Record<string, RotationApp> {
        const out: Record<string, RotationApp> = {};
        const kept = integration.setting('apps', {});
        const entries = Array.isArray(kept) ? kept.map((app, i) => [String(i), app] as const) : isRecord(kept) ? Object.entries(kept) : [];
        for (const [key, app] of entries) {
            if (isRecord(app) && Number.isInteger(app.machine) && typeof app.service === 'string') {
                const created = createdAt(app.created);
                const gone = goneOf(app.gone);
                out[key] = {
                    ...(Object.keys(created).length ? { created } : {}),
                    ...(Object.keys(gone).length ? { gone } : {}),
                    machine: app.machine as number,
                    service: app.service,
                    job: typeof app.job === 'string' ? app.job : null,
                    versions: SecretRotation.versions(app.versions ?? null),
                    newer: SecretRotation.versions(app.newer ?? null),
                };
            }
        }

        return out;
    },

    /** Secret path to version, from whatever was kept. */
    versions(kept: unknown): Record<string, number> {
        const out: Record<string, number> = {};
        const entries = Array.isArray(kept) ? kept.map((version, i) => [String(i), version] as const) : isRecord(kept) ? Object.entries(kept) : [];
        for (const [path, version] of entries) {
            if (typeof version === 'number' && Number.isInteger(version)) out[path] = version;
        }

        return out;
    },
};
