/**
 * App\Support\Updates\PanelUpdates (app/Support/Updates/PanelUpdates.php): newer panel
 * releases and updating to one from the panel. The panel checks the release feed
 * (check), someone asks for an update (request), the updater on the server claims it
 * and runs it, and the panel that comes back finishes it (finish: its machines' daemons
 * are offered the matching release).
 */
import { sql } from 'kysely';
import { ConnectionException, Http } from '@/server/httpClient';
import type { Carbon } from '@/server/laravel/carbon';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { PanelReleases } from '@/server/mcp/Install/PanelReleases';
import { Activity } from '@/server/models/Activity';
import { PanelUpdate } from '@/server/models/PanelUpdate';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { panelVersion } from '@/server/http/shared';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { versionCompare } from '@/server/support/Integrations/cloud';
import { releaseExcerpt } from './ReleaseNotes';

export interface PanelRelease {
    version: string;
    url: string | null;
    publishedAt: string | null;
}

type ReleaseNote = PanelRelease & { name: string | null; summary: string };

export interface PanelCheck {
    release: PanelRelease | null;
    versions: string[];
    notes: ReleaseNote[];
    checkedAt: number;
    reached: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function validVersion(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 40 && /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(value);
}

function readRelease(item: unknown): PanelRelease | null {
    if (!isRecord(item) || !validVersion(item.version)) return null;
    return {
        version: item.version,
        url: typeof item.url === 'string' && item.url.startsWith('https://') ? item.url : null,
        publishedAt: typeof item.publishedAt === 'string' ? item.publishedAt : null,
    };
}

function choices(versions: string[]) {
    const current = PanelUpdates.current();
    if (current === 'dev') return { upgrades: [], rollback: null };
    const index = versions.indexOf(current);
    return {
        upgrades: versions.filter((version) => DaemonUpdates.newer(version, current)),
        rollback: index < 0 ? null : versions[index + 1] ?? null,
    };
}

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
        const release = readRelease(check.release);
        const notes: ReleaseNote[] = [];
        for (const item of Array.isArray(check.notes) ? check.notes.slice(0, 10) : []) {
            const note = readRelease(item);
            if (note && isRecord(item)) notes.push({
                ...note,
                name: typeof item.name === 'string' ? item.name : null,
                summary: typeof item.summary === 'string' ? item.summary : '',
            });
        }

        return {
            release,
            // Older checks only cached the latest release.
            versions: Array.isArray(check.versions) ? check.versions.filter(validVersion) : release ? [release.version] : [],
            notes,
            checkedAt: check.checkedAt as number,
            reached: (check.reached ?? true) === true,
        };
    },

    async whatsNew() {
        const notes = (await PanelUpdates.lastCheck())?.notes ?? [];
        return notes.map(({ name, version, url, summary, publishedAt }, index) => ({
            id: index + 1,
            title: name && name.replace(/^v/, '') !== version ? name : `ServerOS ${version}`,
            slug: version,
            category: 'feature',
            categoryLabel: `v${version}`,
            summary,
            imageUrl: null,
            linkUrl: null,
            linkLabel: null,
            publishedAt,
            url: url?.startsWith('https://github.com/') ? url : PanelReleases.PAGE,
            new: false,
        }));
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
        const previous = fetched ? null : await PanelUpdates.lastCheck();
        const check: PanelCheck = {
            release: fetched ? readRelease(fetched[0]) : previous?.release ?? null,
            versions: fetched ? fetched.map((note) => note.version) : previous?.versions ?? [],
            notes: fetched ? fetched.slice(0, 10) : previous?.notes ?? [],
            checkedAt: now().getTimestamp(),
            reached: fetched !== false,
        };
        await Cache.forever(PanelUpdates.LATEST, check);

        return check;
    },

    /** @throws RuntimeException */
    async request(workspace: Workspace, user: User, version: string | null = null, confirmRollback = false, runAt: Carbon | null = null): Promise<PanelUpdate> {
        const update = await Cache.lock('panel-updates:request', 30).get(() => PanelUpdates.createRequest(workspace, user, version, confirmRollback, runAt));
        if (!update) throw new RuntimeException(__('An update is already on its way.'));
        return update;
    },

    async createRequest(workspace: Workspace, user: User, version: string | null, confirmRollback: boolean, runAt: Carbon | null): Promise<PanelUpdate> {
        await PanelUpdates.expireStale();
        if (await PanelUpdate.query().whereIn('status', [PanelUpdate.REQUESTED, PanelUpdate.RUNNING]).exists()) {
            throw new RuntimeException(__('An update is already on its way.'));
        }
        if (!config('serveros.install.docker') || !(await PanelUpdates.updaterSeen())) {
            throw new RuntimeException(__('The server isn’t running the updater, so this install can’t update from here yet.'));
        }
        const { upgrades, rollback } = choices((await PanelUpdates.lastCheck())?.versions ?? []);
        const target = version ?? upgrades[0];
        if (!target) throw new RuntimeException(__('This install already runs the newest ServerOS.'));
        if (target === rollback) {
            if (!confirmRollback) throw new RuntimeException(__('Confirm the rollback first.'));
        } else if (!upgrades.includes(target)) {
            throw new RuntimeException(__('Choose an available version.'));
        }

        return PanelUpdate.query().create({
            version: target,
            from_version: PanelUpdates.current(),
            workspace_id: workspace.id,
            requested_by: user.id,
            run_at: runAt,
        });
    },

    async cancel(update: PanelUpdate): Promise<boolean> {
        return (await PanelUpdate.query().whereKey(update.id).where('status', PanelUpdate.REQUESTED).whereNotNull('run_at')
            .update({ status: PanelUpdate.CANCELLED, finished_at: now() })) === 1;
    },

    async claim(): Promise<PanelUpdate | null> {
        await Cache.forever(PanelUpdates.UPDATER_SEEN, now().getTimestamp());
        await PanelUpdates.expireStale();

        const update = await PanelUpdate.query().where('status', PanelUpdate.REQUESTED)
            .whereRaw(sql`(run_at is null or run_at <= ${now().toDateTimeString()})`).oldest('id').first();
        if (update === null) return null;
        const claimed = await PanelUpdate.query()
            .whereKey(update.id)
            .where('status', PanelUpdate.REQUESTED)
            .update({ status: PanelUpdate.RUNNING, started_at: now(), updated_at: now() });

        if (claimed !== 1) return null;
        if (update.from_version !== PanelUpdates.current()) {
            await PanelUpdates.failed(update, __('The panel changed version since this was asked for. Choose a version again.'));
            return null;
        }
        return update.refresh();
    },

    /** PanelUpdates::finish() (an instance method in PHP, with its DaemonUpdates). */
    async finish(update: PanelUpdate, daemons: DaemonUpdates = DaemonUpdates.make()): Promise<number> {
        const running = PanelUpdates.current();
        if (running !== update.version) {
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
        await PanelUpdates.recordFailure(update, update.error);
    },

    async recordFailure(update: PanelUpdate, error: string | null): Promise<void> {
        if (update.workspace_id != null) {
            await Activity.system(update.workspace_id, 'panel.update_failed', 'ServerOS', null, { version: update.version, error });
        }
    },

    async expireStale(): Promise<void> {
        const stale = now().subMinutes(PanelUpdates.STALE_MINUTES);
        const requested = PanelUpdate.query().where('status', PanelUpdate.REQUESTED).whereRaw(sql`coalesce(run_at, created_at) < ${stale.toDateTimeString()}`);
        const running = PanelUpdate.query().where('status', PanelUpdate.RUNNING).where('started_at', '<', stale);
        for (const [query, reason] of [
            [requested, __('The server didn’t pick the update up. Check the updater runs there with serveros-panel schedule.')],
            [running, __('The update didn’t finish. See /var/log/serveros-panel-update.log on the server.')],
        ] as const) {
            const error = Array.from(reason).slice(0, 500).join('');
            for (const update of await query.get()) {
                const changed = await query.clone().whereKey(update.id).update({ status: PanelUpdate.FAILED, error, finished_at: now() });
                if (changed === 1) await PanelUpdates.recordFailure(update, error);
            }
        }
    },

    async props(): Promise<Record<string, unknown>> {
        await PanelUpdates.expireStale();
        const check = await PanelUpdates.lastCheck();
        const last = await PanelUpdate.query().with('requester').latest('id').first();
        const requester = last === null ? null : await last.related<User | null>('requester');

        return {
            ...choices(check?.versions ?? []),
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
                          runAt: last.run_at?.toIso8601String() ?? null,
                          requestedAt: last.created_at!.toIso8601String(),
                          finishedAt: last.finished_at?.toIso8601String() ?? null,
                      },
        };
    },

    /** A feed page with only prereleases (null) or an outage (false) leaves the last stable list intact. */
    async fetch(): Promise<ReleaseNote[] | null | false> {
        const feed = String(config('serveros.updates.feed_url') ?? '');
        const { validUrl } = await import('@/server/actions/Machines/CreateJoinCommand');
        if (!validUrl(feed)) return [];
        let response;
        try {
            response = await Http.timeout(10).connectTimeout(5).acceptJson().withUserAgent(`ServerOS/${PanelUpdates.current()}`).get(feed);
        } catch (e) {
            if (e instanceof ConnectionException) return false;
            throw e;
        }
        if (!response.successful()) {
            return response.status() === 404 ? [] : false;
        }

        const data: unknown = response.json();
        if (!isRecord(data)) return false;
        const releases = new Map<string, ReleaseNote>();
        for (const item of Array.isArray(data) ? data : [data]) {
            if (!isRecord(item) || typeof item.tag_name !== 'string' || item.draft || item.prerelease) continue;
            const release = readRelease({ version: item.tag_name.replace(/^v/, ''), url: item.html_url, publishedAt: item.published_at });
            if (!release) continue;
            releases.set(release.version, {
                ...release,
                name: typeof item.name === 'string' ? Str.limit(item.name.trim(), 120, '') : null,
                summary: typeof item.body === 'string' ? releaseExcerpt(item.body) : '',
            });
        }
        if (!releases.size && Array.isArray(data)) return null;
        return [...releases.values()].sort((a, b) => versionCompare(b.version, a.version));
    },
};
