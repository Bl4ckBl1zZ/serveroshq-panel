/**
 * App\Support\Deploys\AppVersions (app/Support/Deploys/AppVersions.php): the versions of an app
 * its machine keeps (the last five commits it ran), which one is live, which can take their
 * data back from the snapshot taken before the next deploy, and rolling back to one.
 */
import { app } from '@/server/laravel/container';
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDeploys } from './AppDeploys';
import { AppReleases } from './AppReleases';
import { filled, isRecord } from './php';

type Bag = Record<string, unknown>;

export interface AppVersion {
    job: DaemonJob;
    commit: string;
    live: boolean;
    restore: { service: string; snapshot: string }[];
    dataAt: string | null;
}

const specOf = (job: DaemonJob): Bag => {
    const command = isRecord(job.command) ? job.command : {};
    return isRecord(command.job) ? command.job : {};
};

export class AppVersions {
    static readonly KEY = 'App\\Support\\Deploys\\AppVersions';
    static readonly KEPT = 5;

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    static make(): AppVersions {
        return app.make<AppVersions>(AppVersions.KEY, () => new AppVersions(DaemonJobQueue.make()));
    }

    static async for(machine: Machine, appName: string): Promise<AppVersion[]> {
        // Newest first, a few at a time: only the kept versions are read, not every deploy and its log.
        const deploys = DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'deploy')
            .where('service', appName)
            .where('state', 'succeeded')
            .with({ user: (q) => q.select('id', 'name') })
            .orderByDesc('created_at')
            .orderByDesc('id')
            .lazy(10);
        const live = (await AppReleases.live(machine))[appName] ?? null;

        const versions: AppVersion[] = [];
        let newer: DaemonJob | null = null;
        for await (const job of deploys) {
            if (!AppDeploys.isApp((job.command as Bag | null)?.job ?? null) || !filled(specOf(job).commit ?? null)) continue;
            const next: DaemonJob | null = newer;
            newer = job;
            const commit = String(specOf(job).commit);
            if (versions.some((v) => v.commit === commit)) continue;
            if (versions.length >= AppVersions.KEPT) break;

            // A Compose app goes back by deploying again, which can't put its data back.
            const restore = next === null || AppVersions.isCompose(job) ? [] : await AppVersions.keptSnapshots(machine, next, commit);

            versions.push({
                job,
                commit,
                live: live !== null && live !== '' && commit.startsWith(live),
                restore,
                dataAt: restore.length === 0 ? null : (next!.created_at?.toIso8601String() ?? null),
            });
        }

        return versions;
    }

    private static isCompose(deploy: DaemonJob): boolean {
        return filled(specOf(deploy).compose_file ?? null);
    }

    private static async keptSnapshots(machine: Machine, deploy: DaemonJob, commit: string): Promise<{ service: string; snapshot: string }[]> {
        const also = toList(specOf(deploy).snapshot_also);
        const result = isRecord(deploy.result) ? deploy.result : {};
        const snapshots = toList(result.pre_deploy_snapshots);
        const taken = snapshots
            .filter((s): s is Bag => isRecord(s) && typeof s.service === 'string' && typeof s.snapshot === 'string')
            .filter((s) => String(s.name ?? '').endsWith('-' + commit.slice(0, 12)) || also.includes(s.service));

        const restore: { service: string; snapshot: string }[] = [];
        for (const snapshot of taken) {
            const row = await Backup.query()
                .where('machine_id', machine.id)
                .where('trigger', 'pre-deploy')
                .where('service', snapshot.service)
                .where('snapshot', snapshot.snapshot)
                .first();
            if (row === null || !(await BackupRunner.keptOnMachine(machine, String(row.service), true)).includes(row.id)) return [];
            restore.push({ service: await BackupRunner.currentKey(row), snapshot: String(snapshot.snapshot) });
        }

        return restore;
    }

    /** @throws RuntimeException */
    async rollback(machine: Machine, user: User, appName: string, commit: string, withData: boolean): Promise<DaemonJob> {
        const version = (await AppVersions.for(machine, appName)).find((v) => v.commit === commit) ?? null;

        let reason: string | null;
        if (version === null) reason = `That version isn’t kept on ${machine.name} any more. It keeps the last ${AppVersions.KEPT}.`;
        else if (version.live) reason = 'That version is already live.';
        else if (withData && AppVersions.isCompose(version.job)) reason = 'A Compose app rolls back its code only. Restore a backup to put its data back.';
        else if (withData && version.restore.length === 0) reason = 'There’s no snapshot of its data to put back. Roll back the code only, or restore a backup.';
        else reason = await this.queue.unavailable(machine, 'rollback');
        if (reason !== null) throw new RuntimeException(reason);

        // A Compose stack keeps no old containers to start again, so going back means deploying
        // that version again, as it was deployed then.
        if (AppVersions.isCompose(version!.job)) return this.queue.deploy(machine, user, specOf(version!.job));

        // Each restore takes a snapshot first and prunes, so it's sent the number of backups to
        // keep, as a restore on its own is.
        return this.queue.queue(
            machine,
            user,
            'rollback',
            { type: 'rollback', service: appName, release: commit, restore: withData ? version!.restore : [], ...(withData ? BackupRunner.keepFor(machine) : {}) },
            appName,
            1800,
        );
    }
}

function toList(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return isRecord(value) ? Object.values(value) : [];
}
