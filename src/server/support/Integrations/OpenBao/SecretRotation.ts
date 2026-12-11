/**
 * App\Support\Integrations\OpenBao\SecretRotation (app/Support/Integrations/OpenBao/SecretRotation.php):
 * which version of the secrets its settings point at an app runs with. A deploy notes each
 * secret's version as it's sent (the secret.read activity entry), and a deploy that succeeds
 * makes those the versions the app runs with. Only version numbers are read, never values.
 *
 * What an account's apps run with is kept in its settings under `apps`, by machine and
 * service: `job`, the deploy those came from, `versions` (secret path to version), and
 * `newer`, the secrets that have changed since, each with the newest version seen. Every write
 * to `apps` happens with the account's row locked, reading it again first.
 */
import { isDeepStrictEqual } from 'node:util';
import { Activity } from '@/server/models/Activity';
import type { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { SecretReferences } from './SecretReferences';

type Bag = Record<string, unknown>;
export type RotationApp = { machine: number; service: string; job: string | null; versions: Record<string, number>; newer: Record<string, number> };

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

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
            const meta = isRecord(read?.meta) ? read.meta : {};
            const versions = SecretRotation.versions(meta.versions ?? null);
            if (read !== null && Object.keys(versions).length > 0) {
                from = meta.integration ?? null;
                entry = { machine: job.machine_id, service: job.service, job: job.id, versions, newer: {} };
            }
        }
        const key = job.machine_id + ':' + job.service;
        for (const account of accounts) {
            const id = account.id;
            // Only an account that gets the app, or has it to forget, needs its row locked. Deciding
            // that unlocked is safe: only another deploy of this app adds it. If that one's write
            // lands after this read, the result is the same as handling this deploy first and the
            // other second, an order a lock allows too, whichever of the two finished first. At
            // worst the account keeps an older deploy's versions, so a check can say a secret
            // changed for an app that no longer reads it, until its next deploy.
            if ((entry === null || id !== from) && !(key in SecretRotation.apps(account))) continue;
            await SecretRotation.change(id, (apps) => {
                if (entry !== null && id === from) {
                    apps[key] = entry;
                } else {
                    delete apps[key];
                }

                return apps;
            });
        }
    },

    /** Changes an account's `apps` with its row locked, from what's kept at that moment, so two writers never undo each other. */
    async change(id: number, change: (apps: Record<string, RotationApp>) => Record<string, RotationApp>): Promise<void> {
        await Integration.changeSettings(id, (integration) => {
            const apps = SecretRotation.apps(integration);
            const changed = change(structuredClone(apps));

            return isDeepStrictEqual(changed, apps) ? (integration.settings ?? {}) : { ...(integration.settings ?? {}), apps: changed };
        });
    },

    /** What an account's apps run with, from whatever was kept. */
    apps(integration: Integration): Record<string, RotationApp> {
        const out: Record<string, RotationApp> = {};
        const kept = integration.setting('apps', {});
        const entries = Array.isArray(kept) ? kept.map((app, i) => [String(i), app] as const) : isRecord(kept) ? Object.entries(kept) : [];
        for (const [key, app] of entries) {
            if (isRecord(app) && Number.isInteger(app.machine) && typeof app.service === 'string') {
                out[key] = {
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
