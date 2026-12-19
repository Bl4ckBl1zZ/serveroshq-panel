/**
 * App\Support\Deploys\AppDeploys (app/Support/Deploys/AppDeploys.php): an app's deploys: what
 * it's set up as (its latest deploy's spec, whether that deploy worked or not, so a failed first
 * deploy can be fixed), whether it's deploying now, its history and why the last one failed.
 */
import { sql } from 'kysely';
import { db, driver } from '@/server/db';
import { fromDateTime } from '@/server/orm/casts';
import { blank } from '@/server/laravel/validation/support';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { pregMatch } from '@/server/laravel/validation';
import { DeployOnPush } from './DeployOnPush';
import { ImageDeploy } from './ImageDeploy';

/** BuildSettings::IMAGE (kept here so BuildSettings needn't load with this module). */
const BUILD_IMAGE = 'image';

const COMMIT_PATTERN = '/^[a-fA-F0-9]{40}$/';

type Bag = Record<string, unknown>;

function isRecord(value: unknown): value is Bag {
    return value !== null && typeof value === 'object';
}

const jobOf = (job: DaemonJob): Bag | null => {
    const command = job.command as Bag | null;
    return command !== null && isRecord(command.job) && !Array.isArray(command.job) ? command.job : null;
};

/**
 * The deploy's created_at as stored, to the microsecond (getRawOriginal('created_at') in PHP). PostgreSQL's timestamp
 * parser here drops the fraction, so it's read back as text there; SQLite and MySQL hand back the stored string.
 */
async function storedCreatedAt(job: DaemonJob): Promise<string | null> {
    if (driver() === 'pgsql') {
        const row = await sql<{ created_at: string | null }>`select created_at::text as created_at from ${sql.table(job.getTable())} where id = ${job.getKey()}`.execute(db());
        return row.rows[0]?.created_at ?? null;
    }
    const raw = job.getRawOriginal('created_at');
    if (raw instanceof Date) return fromDateTime(raw, DaemonJob.dateFormat);

    return raw == null ? null : String(raw);
}

export const AppDeploys = {
    FINISHED: ['succeeded', 'failed', 'timed_out', 'cancelled', 'refused'] as readonly string[],

    FAILED: ['failed', 'timed_out', 'refused'] as readonly string[],

    /**
     * An app ServerOS builds or runs itself, as one release at a time: from code (a repository,
     * or an uploaded .zip) or a prebuilt image. Template stacks (a ready-made Compose file) aren't.
     */
    isApp(spec: unknown): boolean {
        if (!isRecord(spec)) return false;
        const build = spec.build;

        return !blank(spec.repo)
            || (isRecord(build) && (build.method ?? null) === BUILD_IMAGE && !blank(build.image))
            || ImageDeploy.of(spec as Bag) !== null;
    },

    isImage(spec: unknown): boolean {
        return isRecord(spec) && blank(spec.repo) && AppDeploys.isApp(spec);
    },

    /**
     * The deploy whose spec is the app's setup: its newest one sent with settings, in any state. Null when it was never
     * deployed as an app, or when every deploy is from before it was removed (`removed_after`, see forget()).
     */
    async current(machine: Machine, app: string): Promise<DaemonJob | null> {
        const jobs = await AppDeploys.currentCandidates(machine, app).get();
        return jobs.find((job) => job.command != null && AppDeploys.isApp((job.command as Bag).job ?? null)) ?? null;
    },

    currentCandidates(machine: Machine, app: string) {
        const removed = ((machine.app_settings?.[app] ?? {}) as Bag).removed_after ?? null;
        let query = DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', app);
        if (typeof removed === 'string') query = query.where('created_at', '>', removed);
        return query.latest().limit(20);
    },

    /** An app ServerOS deployed that never ran: its deploys all failed, so there's no live release and no container on the machine, only its page. */
    async neverRan(machine: Machine, app: string): Promise<boolean> {
        if ((await AppDeploys.current(machine, app)) === null) return false;
        const { AppReleases } = await import('./AppReleases');
        if (Object.hasOwn(await AppReleases.live(machine), app)) return false;
        const { Placement } = await import('@/server/support/Projects/Placement');

        return Placement.containers(machine, app).length === 0;
    },

    /**
     * Removes an app that never ran, unless it's deploying now (false then): push deploys held for it are cancelled,
     * its settings and scaling log go, and its deploys up to now stop counting (by their own stored time, so one made
     * the same second still goes), so its page and spec go with them. Deploying the same name again starts it fresh.
     * LockTimeoutException when a push deploy of it is being started.
     */
    async forget(machine: Machine, app: string): Promise<boolean> {
        return DeployOnPush.lock(machine, app, async (): Promise<boolean> => {
            // Checked under the lock, so a held deploy can't be released and start in between.
            if ((await AppDeploys.busy(machine, app)) !== null) return false;
            const held = await DaemonJob.query().where('machine_id', machine.id).where('service', app).where('kind', 'deploy').where('state', 'queued').where('held', true).get();
            for (const job of held) {
                await job
                    .forceFill({ state: 'cancelled', held: false, phase: null, error: { phase: 'panel', message: 'The app was removed before this deploy started.' }, finished_at: now() })
                    .save();
            }

            const last = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', app).latest().first();
            const removedAfter = last === null ? null : await storedCreatedAt(last);
            const { AppScalingEvent } = await import('@/server/models/AppScalingEvent');
            await AppScalingEvent.query().where('machine_id', machine.id).where('service', app).delete();
            const { AppScaling } = await import('./AppScaling');
            await AppScaling.changeSettings(machine, app, () => (removedAfter === null || removedAfter === '' ? {} : { removed_after: removedAfter }));

            return true;
        });
    },

    /** The app's spec, without what's only for one deploy. */
    async spec(machine: Machine, app: string): Promise<Bag | null> {
        const job = await AppDeploys.current(machine, app);
        if (job === null) return null;
        const spec: Bag = { ...(jobOf(job) ?? {}) };
        for (const key of ['snapshot_before', 'snapshot_also', 'repo_token', 'registries']) delete spec[key];
        if (isRecord(spec.build) && !Array.isArray(spec.build)) {
            const { no_cache: _dropped, ...build } = spec.build;
            spec.build = build;
        }

        return spec;
    },

    /** The deploy or roll back of the app its machine has now (quiet past its timeout doesn't count), except `except`. */
    async busy(machine: Machine, app: string, except: string | null = null): Promise<DaemonJob | null> {
        let query = DaemonJob.query()
            .where('machine_id', machine.id)
            .where('service', app)
            .whereIn('kind', [...DaemonJob.LONG_KINDS])
            .whereIn('state', ['queued', 'running'])
            .where('held', false);
        if (except !== null) query = query.whereKeyNot(except);
        // DaemonJobQueue::DEPLOY_TIMEOUT_SECS * 3
        const jobs = await query.where('created_at', '>=', now().subSeconds(1800 * 3)).latest().get();

        return jobs.find((job) => !job.isStale()) ?? null;
    },

    /** The branch an app deploys from, as kept in its settings (push_branch, then branch). */
    branch(machine: Machine, app: string): string | null {
        const settings = machine.app_settings?.[app] ?? {};
        for (const key of ['push_branch', 'branch']) {
            const value = (settings as Record<string, unknown>)[key];
            if (typeof value === 'string' && DeployOnPush.BRANCH_PATTERN.test(value)) return value;
        }

        return null;
    },

    async rememberBranch(machine: Machine, app: string, branch: string | null): Promise<void> {
        if (branch === null || !DeployOnPush.BRANCH_PATTERN.test(branch) || pregMatch(COMMIT_PATTERN, branch)) return;
        const settings = { ...(machine.app_settings ?? {}) };
        if (((settings[app] ?? {}) as Bag).branch === branch) return;
        settings[app] = { ...((settings[app] ?? {}) as Bag), branch };
        await machine.forceFill({ app_settings: settings }).save();
    },

    /** The commit a settings change deploys again: the one that's live, so a rolled-back app stays on the version it was rolled back to. */
    async liveCommit(machine: Machine, app: string, spec: Bag): Promise<string> {
        const commit = String(spec.commit ?? '').toLowerCase();
        const { AppReleases } = await import('./AppReleases');
        const live = (await AppReleases.live(machine))[app] ?? null;
        if (live === null || commit.startsWith(live) || blank(spec.repo)) return commit;
        const jobs = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', app).where('state', 'succeeded').latest().limit(50).get();
        const full = jobs.map((job) => String(jobOf(job)?.commit ?? '').toLowerCase()).find((candidate) => candidate.startsWith(live));

        return full ?? commit;
    },

    /** Newest first. */
    async history(machine: Machine, app: string, limit = 30, before: string | null = null): Promise<DaemonJob[]> {
        let query = DaemonJob.query().where('machine_id', machine.id).where('service', app).whereIn('kind', [...DaemonJob.LONG_KINDS]);
        if (before !== null) query = query.where('created_at', '<', before);

        return query.latest().limit(limit).get();
    },

    /** Where a deploy came from: a person (on the dashboard, or through the API, MCP or a workflow), a push, a deploy hook, a retry. */
    trigger(job: DaemonJob): string {
        if (typeof job.trigger === 'string' && job.trigger !== '') return job.trigger;
        const command = job.command as Bag | null;
        const via = isRecord(command?.actor) ? (command.actor as Bag).via : null;

        return typeof via === 'string' && ['api', 'mcp', 'workflow', 'assistant'].includes(via) ? via : 'dashboard';
    },

    async row(job: DaemonJob): Promise<Bag> {
        const { DeployFailure } = await import('./DeployFailure');
        const spec = jobOf(job) ?? {};
        const started = job.created_at;
        const finished = job.finished_at;
        const result = isRecord(job.result) ? (job.result as Bag) : {};
        const build = isRecord(spec.build) ? spec.build : null;
        const error = isRecord(job.error) ? (job.error as Bag) : null;

        return {
            id: job.id,
            kind: job.kind,
            state: job.isStale() ? 'stale' : job.state,
            phase: job.phase,
            progress: job.progress,
            trigger: AppDeploys.trigger(job),
            by: await job.startedByName(),
            commit: job.kind === 'rollback' ? (typeof result.commit === 'string' ? result.commit : (spec.release ?? null)) : !blank(spec.repo) ? (spec.commit ?? null) : null,
            image: build !== null ? (build.image ?? null) : null,
            noCache: Boolean(build?.no_cache ?? false),
            message: error !== null && typeof error.message === 'string' ? error.message : null,
            explanation: AppDeploys.FAILED.includes(job.state) ? await DeployFailure.explain(job) : null,
            retryable: job.isRetryable(),
            createdAt: started?.toIso8601String() ?? null,
            finishedAt: finished?.toIso8601String() ?? null,
            durationSecs: started != null && finished != null ? Math.max(0, Math.trunc(started.diffInSeconds(finished))) : null,
        };
    },

    /** Why the app's latest finished deploy failed, while that's still the last word on it. */
    async lastFailure(machine: Machine, app: string): Promise<Bag | null> {
        const last = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('service', app)
            .whereIn('kind', [...DaemonJob.LONG_KINDS])
            .whereIn('state', ['succeeded', ...AppDeploys.FAILED])
            .latest()
            .first();
        if (last === null || !AppDeploys.FAILED.includes(last.state)) return null;
        const { DeployFailure } = await import('./DeployFailure');
        const error = isRecord(last.error) ? (last.error as Bag) : {};

        return {
            jobId: last.id,
            kind: last.kind,
            state: last.state,
            phase: typeof error.phase === 'string' ? error.phase : last.phase,
            message: typeof error.message === 'string' ? error.message : null,
            nextStep: typeof error.next_step === 'string' ? error.next_step : null,
            keyLine: DeployFailure.keyLine([...(last.log ?? []), ...(Array.isArray(error.output_tail) ? error.output_tail : [])]),
            explanation: await DeployFailure.explain(last),
            at: (last.finished_at ?? last.updated_at)?.toIso8601String() ?? null,
        };
    },
};
