/**
 * App\Support\Updates\PanelUpdates (app/Support/Updates/PanelUpdates.php): newer panel
 * releases and updating to one from the panel. The panel checks the release feed
 * (check), someone asks for an update (request), the updater on the server claims it
 * and runs it, and the panel that comes back finishes it (finish: its machines' daemons
 * are offered the matching release).
 */
import { ConnectionException, Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { PanelUpdate } from '@/server/models/PanelUpdate';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { panelVersion } from '@/server/http/shared';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

export interface PanelRelease {
    version: string;
    url: string | null;
    publishedAt: string | null;
}

export interface PanelCheck {
    release: PanelRelease | null;
    checkedAt: number;
    reached: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export const PanelUpdates = {
    LATEST: 'panel-updates:latest',

    UPDATER_SEEN: 'panel-updates:updater-seen',

    /** InstallPing::version(). */
    current(): string {
        return panelVersion();
    },

    async lastCheck(): Promise<PanelCheck | null> {
        const check = await Cache.get<unknown>(PanelUpdates.LATEST);
        if (!isRecord(check) || !Number.isInteger(check.checkedAt)) {
            return null;
        }
        const release = check.release ?? null;

        return {
            release:
                isRecord(release) && typeof release.version === 'string'
                    ? {
                          version: release.version,
                          url: typeof release.url === 'string' ? release.url : null,
                          publishedAt: typeof release.publishedAt === 'string' ? release.publishedAt : null,
                      }
                    : null,
            checkedAt: check.checkedAt as number,
            reached: (check.reached ?? true) === true,
        };
    },

    async available(): Promise<PanelRelease | null> {
        const current = PanelUpdates.current();
        const release = (await PanelUpdates.lastCheck())?.release ?? null;

        return current !== 'dev' && release !== null && DaemonUpdates.newer(release.version, current) ? release : null;
    },

    async notice(): Promise<{ version: string; current: string } | null> {
        const release = await PanelUpdates.available();
        if (release === null || (await PanelUpdate.query().whereIn('status', [PanelUpdate.REQUESTED, PanelUpdate.RUNNING]).exists())) {
            return null;
        }

        return { version: release.version, current: PanelUpdates.current() };
    },

    async updaterSeen(): Promise<boolean> {
        const seen = await Cache.get<unknown>(PanelUpdates.UPDATER_SEEN);
        const numeric = typeof seen === 'number' || (typeof seen === 'string' && seen.trim() !== '' && !Number.isNaN(Number(seen)));

        return numeric && Math.trunc(Number(seen)) >= now().subMinutes(5).getTimestamp();
    },

    STALE_MINUTES: 30,

    async check(): Promise<PanelCheck> {
        const fetched = await PanelUpdates.fetch();
        let check: PanelCheck = { release: fetched === false ? null : fetched, checkedAt: now().getTimestamp(), reached: true };
        if (fetched === false) {
            check = { release: (await PanelUpdates.lastCheck())?.release ?? null, checkedAt: check.checkedAt, reached: false };
        }
        await Cache.forever(PanelUpdates.LATEST, check);

        return check;
    },

    /** @throws RuntimeException */
    async request(workspace: Workspace, user: User): Promise<PanelUpdate> {
        await PanelUpdates.expireStale();
        if (await PanelUpdate.query().whereIn('status', [PanelUpdate.REQUESTED, PanelUpdate.RUNNING]).exists()) {
            throw new RuntimeException(__('An update is already on its way.'));
        }
        if (!config('serveros.install.docker') || !(await PanelUpdates.updaterSeen())) {
            throw new RuntimeException(__('The server isn’t running the updater, so this install can’t update from here yet.'));
        }
        const release = await PanelUpdates.available();
        if (release === null) throw new RuntimeException(__('This install already runs the newest ServerOS.'));

        return PanelUpdate.query().create({
            version: release.version,
            from_version: PanelUpdates.current(),
            workspace_id: workspace.id,
            requested_by: user.id,
        });
    },

    async claim(): Promise<PanelUpdate | null> {
        await Cache.forever(PanelUpdates.UPDATER_SEEN, now().getTimestamp());
        await PanelUpdates.expireStale();

        const update = await PanelUpdate.query().where('status', PanelUpdate.REQUESTED).oldest('id').first();
        if (update === null) return null;
        const claimed = await PanelUpdate.query()
            .whereKey(update.id)
            .where('status', PanelUpdate.REQUESTED)
            .update({ status: PanelUpdate.RUNNING, started_at: now(), updated_at: now() });

        return claimed === 1 ? await update.refresh() : null;
    },

    /** PanelUpdates::finish() (an instance method in PHP, with its DaemonUpdates). */
    async finish(update: PanelUpdate, daemons: DaemonUpdates = DaemonUpdates.make()): Promise<number> {
        const running = PanelUpdates.current();
        if (running === 'dev' || DaemonUpdates.newer(update.version, running)) {
            await PanelUpdates.failed(update, __('The panel came back on :running, not :version. The image for :version may not be out yet, so try again in a few minutes.', { running, version: update.version }));

            return 0;
        }

        await update.update({ status: PanelUpdate.DONE, error: null, finished_at: now() });
        const workspace = await update.related<Workspace | null>('workspace');
        if (workspace === null) return 0;

        const { Artisan } = await import('@/server/console/kernel');
        await Artisan.call('daemon:sync-releases');
        const { MachinePolicies } = await import('@/server/support/Machines/MachinePolicies');
        let sent = 0;
        for (const machine of await workspace.machines().whereNotNull('uid').whereNull('disconnected_at').get()) {
            if (!machine.isOnline() || (await MachinePolicies.for(machine)).updates === 'automatic' || (await DaemonUpdates.available(machine)) === null) continue;
            try {
                const from = machine.daemon_version;
                const release = await daemons.install(machine);
                await Activity.record(workspace, 'machine.daemon_update', machine.name, machine, await update.related<User | null>('requester'), { from, to: release.version });
                sent++;
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
            }
        }
        await Activity.system(workspace, 'panel.updated', 'ServerOS', null, { from: update.from_version, to: running, machines: sent });

        return sent;
    },

    async failed(update: PanelUpdate, error: string): Promise<void> {
        await update.fail(error);
        if (update.workspace_id != null) {
            await Activity.system(update.workspace_id, 'panel.update_failed', 'ServerOS', null, { version: update.version, error: update.error });
        }
    },

    async expireStale(): Promise<void> {
        const stale = now().subMinutes(PanelUpdates.STALE_MINUTES);
        for (const update of await PanelUpdate.query().where('status', PanelUpdate.REQUESTED).where('created_at', '<', stale).get()) {
            await PanelUpdates.failed(update, __('The server didn’t pick the update up. Check the updater runs there with serveros-panel schedule.'));
        }
        for (const update of await PanelUpdate.query().where('status', PanelUpdate.RUNNING).where('started_at', '<', stale).get()) {
            await PanelUpdates.failed(update, __('The update didn’t finish. See /var/log/serveros-panel-update.log on the server.'));
        }
    },

    async props(): Promise<Record<string, unknown>> {
        await PanelUpdates.expireStale();
        const check = await PanelUpdates.lastCheck();
        const last = await PanelUpdate.query().with('requester').latest('id').first();
        const requester = last === null ? null : await last.related<User | null>('requester');

        return {
            current: PanelUpdates.current(),
            docker: Boolean(config('serveros.install.docker')),
            latest: check?.release ?? null,
            available: (await PanelUpdates.available()) !== null,
            checkedAt: check !== null ? now().setTimestamp(check.checkedAt).toIso8601String() : null,
            reached: check?.reached ?? true,
            updater: await PanelUpdates.updaterSeen(),
            update:
                last === null
                    ? null
                    : {
                          id: last.id,
                          version: last.version,
                          from: last.from_version,
                          status: last.status,
                          error: last.error,
                          by: requester?.name ?? null,
                          requestedAt: last.created_at!.toIso8601String(),
                          finishedAt: last.finished_at?.toIso8601String() ?? null,
                      },
        };
    },

    /** The newest release on the feed; null when there's none (or no feed), false when it couldn't be read. */
    async fetch(): Promise<PanelRelease | null | false> {
        const feed = String(config('serveros.updates.feed_url') ?? '');
        const { validUrl } = await import('@/server/actions/Machines/CreateJoinCommand');
        if (!validUrl(feed)) return null;
        let response;
        try {
            response = await Http.timeout(10).connectTimeout(5).acceptJson().withUserAgent(`ServerOS/${PanelUpdates.current()}`).get(feed);
        } catch (e) {
            if (e instanceof ConnectionException) return false;
            throw e;
        }
        if (!response.successful()) {
            return response.status() === 404 ? null : false;
        }

        const tag = response.json('tag_name');
        if (typeof tag !== 'string' || !/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?\n?$/.test(tag) || response.json('draft') === true || response.json('prerelease') === true) {
            return null;
        }
        const url = response.json('html_url');
        const published = response.json('published_at');

        return {
            version: tag.replace(/^v+/, ''),
            url: typeof url === 'string' && url.startsWith('https://') ? url : null,
            publishedAt: typeof published === 'string' ? published : null,
        };
    },
};
