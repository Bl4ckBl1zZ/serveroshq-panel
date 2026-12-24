/**
 * App\Models\DaemonJob (app/Models/DaemonJob.php), table `daemon_jobs`.
 *
 * A command row for one machine's daemon (port/FACTS.md §4), not a queue job. The
 * uuid `id` is set by DaemonJobQueue (no HasUuids). `command` holds deploy secrets:
 * encrypted and hidden. Datetimes are stored with microseconds ($dateFormat).
 *
 * The `then` column (the follow-up job, array cast) clashes with the thenable
 * check, so it is read with `job.attr<DaemonJobThen | null>('then')` and written
 * with `job.setAttribute('then', ...)`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { Model } from '@/server/orm/Model';
import { DeployFailure } from '@/server/support/Deploys/DeployFailure';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';
import { User } from './User';

/** The `then` column: a follow-up job, queued only after this one succeeds. */
export interface DaemonJobThen {
    kind: string;
    job: Record<string, unknown>;
    service: string | null;
}

export interface DaemonJobAttributes {
    id: string;
    machine_id: number;
    user_id: number | null;
    kind: string;
    service: string | null;
    state: string;
    phase: string | null;
    progress: number | null;
    log: string[] | null;
    result: Record<string, unknown> | null;
    error: Record<string, unknown> | null;
    acknowledged_at: Carbon | null;
    finished_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    command: Record<string, unknown> | null;
    workflow_run_id: number | null;
    workflow_node: string | null;
    impersonation_session_id: number | null;
    mcp_call_id: string | null;
    agent_fix_id: number | null;
    trigger: string | null;
    held: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface DaemonJob extends DaemonJobAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class DaemonJob extends Model {
    static override table = 'daemon_jobs';
    static override phpClass = 'App\\Models\\DaemonJob';
    static override keyType = 'string' as const;
    static override incrementing = false;
    static override guarded = [];
    static override hidden = ['command'];
    static override dateFormat = 'Y-m-d H:i:s.u';
    static override casts = {
        command: 'encrypted:array',
        log: 'array',
        result: 'array',
        error: 'array',
        then: 'array',
        acknowledged_at: 'datetime',
        finished_at: 'datetime',
        held: 'boolean',
    } as const;

    static readonly STALE_AFTER_MINUTES = 10;
    /** Kinds that build or switch an app: quiet for a long while is normal there, so they're only stale once their own time is up. */
    static readonly LONG_KINDS = ['deploy', 'rollback'] as const;
    /**
     * Copying a whole machine (for hours, with a big file going quietly)
     * and putting the copy in place: also stale only once their own time is
     * up, not after the ten quiet minutes other jobs get.
     */
    static readonly QUIET_KINDS = ['clone_send', 'clone_apply'] as const;
    /** Jobs whose output is a console's: shown only to people who see the console. */
    static readonly CONSOLE_KINDS = ['service_exec', 'agent_run'] as const;
    static readonly STOPPED_WAITING = 'Stopped waiting: the daemon never reported back on this job.';
    static readonly STOPPED = 'Stopped: ServerOS asked the machine to cancel it.';

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    isActive(): boolean {
        return this.state === 'queued' || this.state === 'running';
    }

    /**
     * A held job is waiting in the panel on purpose, so it's never stale. A deploy can
     * go quiet for a long build step, so it's stale only once no word has come for
     * longer than its whole timeout.
     */
    isStale(): boolean {
        if (!this.isActive() || this.held || this.updated_at == null) return false;
        const quiet = ([...DaemonJob.LONG_KINDS, ...DaemonJob.QUIET_KINDS] as string[]).includes(this.kind)
            ? Math.max(DaemonJob.STALE_AFTER_MINUTES * 60, this.timeoutSecs() + 120)
            : DaemonJob.STALE_AFTER_MINUTES * 60;
        return this.updated_at.lt(now().subSeconds(quiet));
    }

    timeoutSecs(): number {
        const timeout = this.command?.timeout_secs ?? null;
        return typeof timeout === 'number' && Number.isInteger(timeout) && timeout > 0 ? timeout : 1800;
    }

    /** Whether someone stopped waiting on it in the panel while the machine may still have been working. */
    stoppedWaiting(): boolean {
        const error = this.error && typeof this.error === 'object' ? this.error : {};
        return (
            this.state === 'cancelled' &&
            (error.phase ?? null) === 'panel' &&
            ((error.stopped ?? false) === true || error.message === DaemonJob.STOPPED_WAITING || error.message === DaemonJob.STOPPED)
        );
    }

    isRetryable(): boolean {
        return this.kind === 'deploy' && this.command != null;
    }

    /**
     * A machine page lists jobs without their logs. A console command keeps
     * its output, because that is the terminal. Opening a job loads its log.
     * (Async: DeployFailure::explain reads the machine relation.)
     */
    async toPageProps(seesConsole: boolean, withLog: boolean): Promise<Record<string, unknown>> {
        const hidden = (DaemonJob.CONSOLE_KINDS as readonly string[]).includes(this.kind) && !seesConsole;
        const error = this.error;
        let shownError: unknown = error ?? null;
        if (hidden && error !== null && typeof error === 'object') {
            shownError = Array.isArray(error) ? error : Object.fromEntries(Object.entries(error).filter(([key]) => key !== 'output_tail'));
        }
        const job = (this.command as Record<string, unknown> | null)?.job as Record<string, unknown> | undefined;

        return {
            id: this.id,
            kind: this.kind,
            service: this.service ?? null,
            command: this.kind === 'service_exec' && !hidden ? (job?.command ?? null) : null,
            state: this.state,
            phase: this.phase ?? null,
            progress: this.progress ?? null,
            log: hidden ? [] : withLog ? (this.log ?? []) : null,
            result: hidden ? null : (this.result ?? null),
            error: shownError,
            explanation: hidden ? null : await DeployFailure.explain(this),
            createdAt: this.created_at?.toIso8601String() ?? null,
            updatedAt: this.updated_at?.toIso8601String() ?? null,
            retryable: this.isRetryable(),
            stale: this.isStale(),
        };
    }

    /** AuditContext::SUPPORT. */
    static readonly SUPPORT = 'ServerOS Support';

    /** CreditsWhoStartedIt::startedByName(): "ServerOS Support" (through `t`, PHP's __()) when started while viewing as someone. */
    async startedByName(t: (text: string) => string = __): Promise<string | null> {
        if (this.impersonation_session_id != null) return t(DaemonJob.SUPPORT);
        return (await this.related<User | null>('user'))?.name ?? null;
    }
}
