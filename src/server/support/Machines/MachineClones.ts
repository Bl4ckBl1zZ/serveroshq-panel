/**
 * App\Support\Machines\MachineClones (app/Support/Machines/MachineClones.php).
 *
 * A move of a whole machine ("machine" mode of a MachineMove): everything
 * on the source is copied to a fresh destination as it is, then the
 * destination takes the source's place. It moves on as the machines report
 * jobs finished, as the destination says hello, and once a minute from
 * moves:tick:
 *
 *   copying       the destination lets the move's key send into a staging
 *                 folder (clone_receiver), and the source copies itself
 *                 there while everything runs (clone_send)
 *   ready         the copy is there; the source hasn't changed
 *   switching     the source stops and disables what writes and sends
 *                 what changed (clone_send, final), the destination puts
 *                 the copy in place and restarts (clone_apply), and once
 *                 it's back the two machine rows swap their hardware
 *                 (MachineIdentity):
 *                 the source's row, with its name, apps and settings, is
 *                 the new machine, and the destination's row is the old
 *                 one, "<name> (old)". Cloudflare records follow the address
 *   switched      done; the old machine stays stopped, its writers kept
 *                 from starting on a reboot, to roll back to
 *   rolling_back  the rows swap back, the old machine enables and starts
 *                 what the last copy stopped, and the new one stops it all
 *   completed, rolled_back, cancelled (the copy is cleared off the
 *   destination) or failed (tried again, or cancelled or rolled back)
 *
 * Each step runs in one transaction with the move locked, and the jobs it
 * queues go out once it commits.
 */
import { afterCommit, transaction } from '@/server/db';
import { PointCloudflareDomains } from '@/server/jobs/PointCloudflareDomains';
import { ResendMachineSettings } from '@/server/jobs/ResendMachineSettings';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { __ as say } from '@/server/laravel/translator';
import { isArray, mbSubstr, values } from '@/server/laravel/validation/support';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import { Machine } from '@/server/models/Machine';
import { MachineMove, type CloneDest, type CloneDomains, type CloneStart, type MoveClone } from '@/server/models/MachineMove';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import { ReceiverKey } from '@/server/support/Backups/ReceiverKey';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { MachineCloneCheck, numberOrNull } from './MachineCloneCheck';
import { MachineIdentity } from './MachineIdentity';
import { MachineMoves } from './MachineMoves';

type Bag = Record<string, unknown>;

/**
 * How long the daemon gives each job. A copy (either round) can take
 * hours on a big machine; putting it in place is hard links, so minutes;
 * the rest are quick. Setting up the receiver may install rsync first.
 */
const RECEIVER_TIMEOUT = 600;
const SEND_TIMEOUT = 6 * 3600;
const APPLY_TIMEOUT = 30 * 60;
const UNITS_TIMEOUT = 300;

/** Times clearing the copy off the destination is tried before it's left to the user. */
const TRIES = 3;

/** How long after a move ends the tick still finishes clearing up after it. */
const LEFTOVER_DAYS = 30;

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
export const fromOf = (move: MachineMove): Promise<Machine> => move.related<Machine>('from');
export const toOf = (move: MachineMove): Promise<Machine> => move.related<Machine>('to');
export const findJob = async (id: string | null | undefined): Promise<DaemonJob | null> => (id == null ? null : DaemonJob.query().find(id));
/** What went wrong with a job, as the machine said it. */
export const whyOf = (job: DaemonJob): string => String(job.error?.message ?? say('The job didn’t finish.'));

/** Runs `work`, handing a RuntimeException (a job that can't be queued) to `refused`. */
export async function refusable<T>(work: () => Promise<T>, refused: (message: string) => Promise<T> | T): Promise<T> {
    try {
        return await work();
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;

        return refused(e.message);
    }
}

export type ClonePresent = {
    step: string;
    progress: number | null;
    phase: string | null;
    copied: { bytes: number | null; files: number | null } | null;
    lastCopy: { bytes: number | null; files: number | null } | null;
    stopped: number;
    swapped: boolean;
    backBy: string | null;
    oldName: string;
    domains: CloneDomains | null;
};

export class MachineClones {
    static readonly phpClass = 'App\\Support\\Machines\\MachineClones';

    /** The daemon jobs a machine move sends. */
    static readonly KINDS: readonly string[] = ['clone_receiver', 'clone_send', 'clone_apply', 'clone_stop', 'clone_start', 'clone_cleanup'];

    /** How long the destination has to say hello again after it restarts with the copy. */
    static readonly RESTART_WAIT_MINUTES = 10;

    /** Jobs queued by the step running now. */
    private queued: DaemonJob[] = [];

    private settling = false;

    /** One per request or job: it remembers the jobs its running step queued. */
    constructor(
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly keys: ReceiverKey = ReceiverKey.make(),
    ) {}

    /** Starts copying. MachineMoves::start has checked the move can. */
    async start(from: Machine, to: Machine, user: User): Promise<MachineMove> {
        const pair = await this.keys.generate();

        return this.step(async () => {
            // Both machines are locked, so two starts at once can't both get past this.
            await Machine.query().whereKey([from.id, to.id]).orderBy('id').lockForUpdate().get();
            const reason = await MachineMoves.busy(from, to);
            if (reason !== null) throw new RuntimeException(reason);
            const move = await MachineMove.query().create({
                workspace_id: from.workspace_id,
                from_machine_id: from.id,
                to_machine_id: to.id,
                user_id: user.id,
                state: 'copying',
                mode: 'machine',
            });
            await move
                .forceFill({
                    private_key: pair.private,
                    public_key: pair.public,
                    clone: { step: 'receiver', job: null, finals: [], applies: [], swapped: false, to_name: to.name } satisfies MoveClone,
                })
                .save();
            await this.forward(move, user);
            await Activity.record(move.workspace_id, 'machine.move_start', from.name, from, user, { to: to.name, mode: 'machine' });

            return move;
        });
    }

    async switchOver(move: MachineMove, user: User): Promise<void> {
        await this.step(async () => {
            const locked = await MachineClones.lock(move);
            if (locked.state !== 'ready') throw new RuntimeException(say('Only a move that’s ready can switch over.'));
            for (const machine of [await fromOf(locked), await toOf(locked)]) {
                const reason = await this.queue.unavailableReason(machine);
                if (reason !== null) throw new RuntimeException(say(reason[0], reason[1]));
            }
            await locked.forceFill({ state: 'switching', round: 2, clone: { ...MachineClones.clone(locked), step: 'final', job: null }, error: null }).save();
            await MachineClones.record(locked, 'machine.move_switch', user);
        });

        await this.advance(move);
    }

    /**
     * Puts everything back on the old machine: the rows swap back if they
     * had, the old machine enables and starts what the last copy stopped and
     * disabled (tried again until it has, if it's offline), and the new one
     * stops everything the copy brought, now or once it's back.
     */
    async rollBack(move: MachineMove, user: User): Promise<void> {
        await this.step(async () => {
            const locked = await MachineClones.lock(move);
            if (!['switching', 'switched', 'failed'].includes(locked.state) || locked.round !== 2) throw new RuntimeException(say('This move can’t be rolled back.'));
            await locked.forceFill({ state: 'rolling_back', error: null, clone: { ...MachineClones.clone(locked), back: { start: null, dest: null } } }).save();
            await MachineClones.record(locked, 'machine.move_rollback', user);
        });

        await this.advance(move);
    }

    async finish(move: MachineMove, user: User): Promise<void> {
        await this.step(async () => {
            const locked = await MachineClones.lock(move);
            if (locked.state !== 'switched') throw new RuntimeException(say('Only a move that has switched over can be finished.'));
            await locked.forceFill({ state: 'completed', finished_at: now() }).save();
            await MachineClones.record(locked, 'machine.move_finish', user);
        });
    }

    /**
     * Stops a move before the switch-over: a copy on its way is stopped, and
     * the destination deletes what it was sent and lets go of the move's key.
     * Nothing on the source changes.
     */
    async cancel(move: MachineMove, user: User): Promise<void> {
        await this.step(async () => {
            const locked = await MachineClones.lock(move);
            if (!['copying', 'ready', 'failed'].includes(locked.state) || locked.round !== 1) {
                throw new RuntimeException(say('A move that has started switching over is rolled back instead.'));
            }
            const clone = MachineClones.clone(locked);
            const job = await findJob(clone.job);
            if (job !== null && job.isActive()) await afterCommit(() => this.queue.stopWaiting(job));
            await locked.forceFill({ state: 'cancelled', finished_at: now(), clone: { ...clone, cleanup: { state: 'waiting', job: null, tries: 0 } } }).save();
            await MachineClones.record(locked, 'machine.move_cancel', user);
        });

        await this.advance(move);
    }

    async retry(move: MachineMove, user: User): Promise<void> {
        await this.step(async () => {
            const locked = await MachineClones.lock(move);
            if (locked.state !== 'failed') throw new RuntimeException(say('Only a move that failed can be tried again.'));
            const clone = MachineClones.clone(locked);
            // A restart that took too long is waited for again (and one that's back
            // since takes over now); any other step is sent again.
            if (clone.step === 'rebooting') clone.wait_from = now().toIso8601String();
            else clone.job = null;
            await locked.forceFill({ state: locked.round === 1 ? 'copying' : 'switching', clone, error: null }).save();
            await MachineClones.record(locked, 'machine.move_retry', user);
        });

        await this.advance(move);
    }

    async jobFinished(job: DaemonJob): Promise<void> {
        if (!MachineClones.KINDS.includes(job.kind) || job.isActive()) return;
        for (const move of await MachineClones.involving(job.machine_id)) await this.advance(move);
    }

    /**
     * A machine's daemon said hello: a destination back from its restart
     * takes the source's place now, before its first report, and one a
     * rollback left running stops what the copy brought. Returns the row
     * the daemon belongs to now.
     */
    async saidHello(machine: Machine): Promise<Machine> {
        const uid = machine.uid;
        const moves = await MachineMove.query()
            .where('mode', 'machine')
            .where('to_machine_id', machine.id)
            .where((q) => q.where('state', 'switching').orWhere(MachineClones.leftover(now())))
            .get();
        for (const move of moves) await this.advance(move);

        return moves.length === 0 || uid === null ? machine : ((await Machine.query().where('uid', uid).first()) ?? machine);
    }

    async tick(at: Carbon): Promise<void> {
        const moves = await MachineMove.query()
            .where('mode', 'machine')
            .where((q) => q.whereIn('state', ['copying', 'switching', 'rolling_back']).orWhere(MachineClones.leftover(at)))
            .get();
        for (const move of moves) await this.advance(move);
    }

    /** What MachineMoves::present() adds for a machine move. */
    static async present(move: MachineMove): Promise<ClonePresent> {
        const clone = MachineClones.clone(move);
        const job = await findJob(clone.job);
        const live = job !== null && job.isActive() ? job : null;
        const [from, to] = [await fromOf(move), await toOf(move)];
        const domains = clone.domains ?? (['copying', 'ready', 'switching', 'failed'].includes(move.state) ? await MachineCloneCheck.domains(from) : null);
        const since = clone.wait_from ?? clone.waiting_since ?? null;

        return {
            step: clone.step,
            progress: live?.progress ?? null,
            phase: live?.phase ?? null,
            copied: clone.sent === undefined ? null : { bytes: clone.sent.bytes, files: clone.sent.files },
            lastCopy: clone.final === undefined ? null : { bytes: clone.final.bytes, files: clone.final.files },
            stopped: (await MachineClones.stopped(clone)).length,
            swapped: clone.swapped,
            backBy: clone.step === 'rebooting' && since !== null ? Carbon.parse(since).addMinutes(MachineClones.RESTART_WAIT_MINUTES).toIso8601String() : null,
            oldName: clone.swapped ? to.name : MachineCloneCheck.oldName(from),
            domains,
        };
    }

    /**
     * Runs one step in a transaction, with the jobs it queues sent once it
     * commits. A job the gateway refuses then moves the move on at once.
     */
    private async step<T>(work: () => Promise<T>): Promise<T> {
        const outer = this.queued;
        this.queued = [];
        let result: T;
        let queued: DaemonJob[];
        try {
            result = await transaction(() => DaemonJobQueue.afterCommit(work));
            // Filled by send() while `work` ran.
            queued = this.queued;
        } finally {
            this.queued = outer;
        }
        if (!this.settling) {
            this.settling = true;
            try {
                for (const job of queued) {
                    if ((await job.refresh()).state === 'refused') await this.jobFinished(job);
                }
            } finally {
                this.settling = false;
            }
        }

        return result;
    }

    private async advance(stale: MachineMove): Promise<void> {
        await this.step(async () => {
            const move = await MachineMove.query().lockForUpdate().find(stale.id);
            if (move === null || !move.whole() || move.clone === null) return;
            const user = await MachineClones.actor(move);
            if (user === null) return;
            switch (move.state) {
                case 'copying':
                case 'switching':
                    return this.forward(move, user);
                case 'rolling_back':
                    return this.backward(move, user);
                case 'cancelled':
                    return this.clearUp(move, user);
                case 'rolled_back':
                    return this.stopLeftovers(move, user);
            }
        });
    }

    /** Who a move's jobs are sent for: whoever started it, or the workspace's owner. */
    static async actor(move: MachineMove): Promise<User | null> {
        return (await move.related<User | null>('user')) ?? (await (await move.related<Workspace>('workspace')).related<User | null>('owner'));
    }

    /** Copying, and switching over: each step's job is sent, waited for, and leads to the next. */
    private async forward(move: MachineMove, user: User): Promise<void> {
        for (let pass = 1; pass <= 4; pass++) {
            const clone = MachineClones.clone(move);
            const step = clone.step;
            if (step === 'rebooting') return this.awaitRestart(move);
            if (!['receiver', 'sending', 'final', 'applying'].includes(step)) return;
            const job = await findJob(clone.job);
            if (job === null) return this.sendStep(move, user, step);
            if (job.isActive()) {
                if (await this.overdue(job)) {
                    await this.fail(
                        move,
                        say(':machine stopped reporting on the job, so the move can’t tell how it went. Try again once it’s back.', { machine: (await job.related<Machine>('machine')).name }),
                    );
                }

                return;
            }
            if (job.state !== 'succeeded') return this.fail(move, await this.failure(move, step, job));
            if (!(await this.stepDone(move, step, job))) return;
        }
    }

    /** Sends the job for a step: what the step waits on next. */
    private async sendStep(move: MachineMove, user: User, step: string): Promise<void> {
        const clone = MachineClones.clone(move);
        const [from, to] = [await fromOf(move), await toOf(move)];
        // The account the receiver said to send as.
        const account = clone.receiver?.user ?? null;
        const sending = step === 'sending' || step === 'final';
        if (sending && account === null) return this.fail(move, say(':to didn’t say which account to send the copy to.', { to: to.name }));

        const job = await refusable<DaemonJob | null>(
            () => {
                if (step === 'receiver') return this.send(to, user, 'clone_receiver', { type: 'clone_receiver', public_key: move.public_key ?? '' }, RECEIVER_TIMEOUT);
                if (sending) {
                    return this.send(
                        from,
                        user,
                        'clone_send',
                        {
                            type: 'clone_send',
                            host: to.ip_address ?? '',
                            port: 22,
                            user: account,
                            private_key: move.private_key ?? '',
                            host_key: move.host_key ?? '',
                            final: step === 'final',
                        },
                        SEND_TIMEOUT,
                    );
                }

                return this.send(to, user, 'clone_apply', { type: 'clone_apply', reboot: true }, APPLY_TIMEOUT);
            },
            async (message) => {
                await this.fail(move, message);

                return null;
            },
        );
        if (job === null) return;

        clone.job = job.id;
        if (step === 'final') clone.finals = [...clone.finals, job.id];
        if (step === 'applying') {
            clone.applies = [...clone.applies, job.id];
            // How the destination's restart is told from a hello before it.
            clone.boot_ts = numberOrNull(to.facts?.boot_ts);
        }
        await move.forceFill({ clone }).save();
    }

    /** A step's job succeeded: true when the next step's job is to go out now. */
    private async stepDone(move: MachineMove, step: string, job: DaemonJob): Promise<boolean> {
        const clone = MachineClones.clone(move);
        const result = job.result ?? {};
        const stats = { bytes: numberOrNull(result.bytes), files: numberOrNull(result.files), seconds: numberOrNull(result.seconds) };

        if (step === 'receiver') {
            const problem = await this.receiverProblem(move, result);
            if (problem !== null) {
                await this.fail(move, problem);

                return false;
            }
            await move
                .forceFill({
                    host_key: mbSubstr(String(result.host_key), 0, 1000),
                    clone: {
                        ...clone,
                        step: 'sending',
                        job: null,
                        receiver: {
                            user: mbSubstr(String(result.user), 0, 64),
                            staging: typeof result.staging === 'string' ? mbSubstr(result.staging, 0, 255) : null,
                            free_bytes: numberOrNull(result.free_bytes),
                        },
                    },
                })
                .save();

            return true;
        }
        if (step === 'sending') {
            await move.forceFill({ state: 'ready', clone: { ...clone, step: 'ready', job: null, sent: stats } }).save();

            return false;
        }
        if (step === 'final') {
            await move.forceFill({ clone: { ...clone, step: 'applying', job: null, final: stats } }).save();

            return true;
        }
        const at = now().toIso8601String();
        await move.forceFill({ clone: { ...clone, step: 'rebooting', job: null, waiting_since: at, wait_from: at, rebooting: result.rebooting !== false } }).save();

        return true;
    }

    /**
     * What the destination said it is, checked again: the same OS and
     * architecture as the source, room for everything, a host key, and the
     * account the copy is sent as (the receiver's own, whatever it's called).
     */
    private async receiverProblem(move: MachineMove, result: Bag): Promise<string | null> {
        const [from, to] = [await fromOf(move), await toOf(move)];
        if (typeof result.host_key !== 'string' || result.host_key === '') {
            return say(':to didn’t say which host key it answers with.', { to: to.name });
        }
        if (typeof result.user !== 'string' || result.user.trim() === '') {
            return say(':to didn’t say which account to send the copy to.', { to: to.name });
        }
        const os = MachineCloneCheck.os(from);
        const said = isRecord(result.os) ? result.os : {};
        const theirs =
            typeof said.id === 'string' && typeof said.version_id === 'string' && typeof result.arch === 'string'
                ? [said.id.toLowerCase(), said.version_id, result.arch.toLowerCase()]
                : null;
        if (os !== null && theirs !== null && os.some((part, i) => part !== theirs[i])) {
            return say(':from runs :os and :to runs :other. A whole machine moves only to one with the same OS release and architecture.', {
                from: from.name,
                os: os.join(' '),
                to: to.name,
                other: theirs.join(' '),
            });
        }
        const used = MachineCloneCheck.used(from);
        const free = numberOrNull(result.free_bytes);
        if (used !== null && free !== null && free < Math.ceil(used * MachineCloneCheck.HEADROOM)) {
            return say(':to has :free free, and everything on :from takes :used. Pick a machine with more disk.', {
                to: to.name,
                free: WorkspaceHealth.bytes(free),
                from: from.name,
                used: WorkspaceHealth.bytes(used),
            });
        }

        return null;
    }

    /** Why a step's job didn't succeed, for the person. */
    private async failure(move: MachineMove, step: string, job: DaemonJob): Promise<string> {
        const names = { from: (await fromOf(move)).name, to: (await toOf(move)).name, error: mbSubstr(whyOf(job), 0, 1000) };
        switch (step) {
            case 'receiver':
                return say(':to couldn’t be set up to receive the copy: :error', names);
            case 'sending':
                return say('Copying :from to :to failed: :error', names);
            case 'final':
                return say('The last copy failed: :error :from starts what it stopped again, so nothing has changed. Try again, or roll back.', names);
            default:
                return say(':to couldn’t put the copy in place: :error Try again, or roll back to start :from’s services again.', names);
        }
    }

    /**
     * The destination restarts with the copy in place. Once its daemon has
     * said hello again since, from a new boot, it takes the source's place;
     * one that isn't back in time fails the move.
     */
    private async awaitRestart(move: MachineMove): Promise<void> {
        const clone = MachineClones.clone(move);
        const to = await Machine.query().find(move.to_machine_id);
        const since = Carbon.parse(clone.waiting_since ?? now().toIso8601String());
        const boot = clone.boot_ts ?? null;
        const back =
            to !== null &&
            to.isOnline() &&
            to.connected_at !== null &&
            to.connected_at.gt(since) &&
            (!(clone.rebooting ?? true) || boot === null || (numberOrNull(to.facts?.boot_ts) ?? 0) !== boot);
        if (back) return this.takeOver(move);
        if (Carbon.parse(clone.wait_from ?? since.toIso8601String()).lt(now().subMinutes(MachineClones.RESTART_WAIT_MINUTES))) {
            await this.fail(
                move,
                say(':to didn’t come back within :minutes minutes of restarting. Check it at your provider. Once it’s back, try again, or roll back to start :from’s services again.', {
                    to: (await toOf(move)).name,
                    minutes: String(MachineClones.RESTART_WAIT_MINUTES),
                    from: (await fromOf(move)).name,
                }),
            );
        }
    }

    /**
     * The swap: the source's row describes the new machine and the
     * destination's the old one, named after the source. The source's
     * Cloudflare records follow its new address.
     */
    private async takeOver(move: MachineMove): Promise<void> {
        const [from, to] = [await fromOf(move), await toOf(move)];
        await MachineIdentity.swap(from, to);
        await to.forceFill({ name: MachineCloneCheck.oldName(from) }).save();
        await move
            .forceFill({
                state: 'switched',
                switched_at: now(),
                error: null,
                clone: { ...MachineClones.clone(move), step: 'switched', swapped: true, domains: await MachineCloneCheck.domains(from) },
            })
            .save();
        await MachineClones.repoint(from);
        await MachineClones.resend(from, to);
    }

    /** One pass of a rollback: done once the old machine has its services back and the new one is told to stop its own. */
    private async backward(move: MachineMove, user: User): Promise<void> {
        const clone = MachineClones.clone(move);
        // A last copy or a step putting it in place that's still going finishes first:
        // it may stop more on the old machine, or start the copy on the new one.
        for (const id of [...clone.finals, ...clone.applies]) {
            const job = await findJob(id);
            if (job !== null && job.isActive() && !(await this.overdue(job))) {
                await move.forceFill({ error: say('Rolling back once :machine has finished what it’s doing.', { machine: (await job.related<Machine>('machine')).name }) }).save();

                return;
            }
        }

        const [from, to] = [await fromOf(move), await toOf(move)];
        if (clone.swapped) {
            await MachineIdentity.swap(from, to);
            await to.forceFill({ name: clone.to_name ?? to.name }).save();
            clone.swapped = false;
            await move.forceFill({ clone }).save();
            await MachineClones.repoint(from);
            await MachineClones.resend(from, to);
        }

        let done = true;
        const problems: string[] = [];
        const back = clone.back ?? { start: null, dest: null };

        // The old machine enables and starts what the last copy stopped and disabled.
        const units = await MachineClones.stopped(clone);
        let start: CloneStart | null = back.start;
        if (units.length > 0 && start?.state !== 'done') {
            const job = await findJob(start?.job);
            const offline = await this.queue.unavailable(from);
            if (job !== null && job.isActive() && !(await this.overdue(job))) {
                done = false;
            } else if (job !== null && !['queued', 'running', 'refused'].includes(job.state)) {
                start =
                    job.state === 'succeeded'
                        ? { state: 'done', job: job.id, failed: MachineClones.failedUnits(job) }
                        : { state: 'done', job: job.id, error: mbSubstr(whyOf(job), 0, 500) };
            } else if (offline !== null) {
                done = false;
                problems.push(say(':from is offline. What it stopped for the last copy starts once it’s back.', { from: from.name }));
            } else {
                start = await refusable<CloneStart | null>(
                    async () => ({ state: 'starting', job: (await this.send(from, user, 'clone_start', { type: 'clone_start', units }, UNITS_TIMEOUT)).id }),
                    (message) => {
                        problems.push(message);

                        return start;
                    },
                );
                done = false;
            }
        }
        const failed = start?.failed ?? [];
        if (failed.length > 0) problems.push(say('These didn’t start on :from, so start them yourself: :list', { from: from.name, list: failed.join('; ') }));
        if (typeof start?.error === 'string') {
            problems.push(say(':from couldn’t start what it stopped for the last copy: :error Start it yourself.', { from: from.name, error: start.error }));
        }

        // The new machine stops what the copy brought, and clears what's left of it.
        const dest = await this.stopDestination(move, user, back.dest);
        if (dest.state === 'sent') done = false;
        problems.push(...(await MachineClones.destinationProblems(move, dest)));

        clone.back = { start, dest };
        const error = problems.length === 0 ? null : mbSubstr([...new Set(problems)].join(' '), 0, 2000);
        await move.forceFill(done ? { state: 'rolled_back', finished_at: now(), error, clone } : { error, clone }).save();
    }

    /**
     * Tells the new machine to stop and disable everything the copy put on
     * it (when the copy was put in place) and to clear what's left of the
     * copy. Offline, it's told once it's back.
     */
    private async stopDestination(move: MachineMove, user: User, dest: CloneDest | null): Promise<CloneDest> {
        const clone = MachineClones.clone(move);
        const to = await toOf(move);
        let state = dest?.state ?? 'waiting';
        const jobs = dest?.jobs ?? [];

        if (state === 'sent') {
            const sent = await DaemonJob.query().whereKey(jobs).get();
            for (const job of sent) {
                if (job.isActive() && !(await this.overdue(job))) return { state: 'sent', jobs };
            }
            // One that never got there is sent again.
            if (sent.length < jobs.length || sent.some((job) => ['refused', 'queued', 'running'].includes(job.state))) {
                state = 'waiting';
            } else {
                const failed = sent.find((job) => job.state !== 'succeeded');

                return { state: 'done', jobs, error: failed === undefined ? null : mbSubstr(whyOf(failed), 0, 500) };
            }
        }
        if (state !== 'waiting' || (await this.queue.unavailable(to)) !== null) return { state, jobs, error: dest?.error ?? null };

        return refusable<CloneDest>(
            async () => {
                const ids: string[] = [];
                if (clone.applies.length > 0) ids.push((await this.send(to, user, 'clone_stop', { type: 'clone_stop', disable: true }, UNITS_TIMEOUT)).id);
                ids.push((await this.send(to, user, 'clone_cleanup', { type: 'clone_cleanup', public_key: move.public_key ?? '' }, UNITS_TIMEOUT)).id);

                return { state: 'sent', jobs: ids };
            },
            () => ({ state: 'waiting', jobs: [] }),
        );
    }

    private static async destinationProblems(move: MachineMove, dest: CloneDest): Promise<string[]> {
        const applied = MachineClones.clone(move).applies.length > 0;
        const to = (await toOf(move)).name;
        const problems: string[] = [];
        if (dest.state === 'waiting') {
            problems.push(
                applied
                    ? say(':to is offline. ServerOS stops everything the copy started on it once it’s back.', { to })
                    : say(':to is offline. ServerOS clears the copy off it once it’s back.', { to }),
            );
        }
        if (typeof dest.error === 'string') {
            problems.push(
                applied
                    ? say(':to couldn’t stop everything the copy started on it: :error Stop it there yourself, or remove the machine.', { to, error: dest.error })
                    : say(':to couldn’t clear the copy off it: :error', { to, error: dest.error }),
            );
        }

        return problems;
    }

    /** After a rollback, a new machine that was offline stops what the copy brought once it's back. */
    private async stopLeftovers(move: MachineMove, user: User): Promise<void> {
        const clone = MachineClones.clone(move);
        const back = clone.back;
        if (back === undefined || back.dest === null || !['waiting', 'sent'].includes(back.dest.state)) return;
        const dest = await this.stopDestination(move, user, back.dest);
        const update: Bag = { clone: { ...clone, back: { start: back.start, dest } } };
        if (dest.state === 'done') {
            const problems = await MachineClones.destinationProblems(move, dest);
            update.error = problems.length === 0 ? null : problems.join(' ');
        }
        await move.forceFill(update).save();
    }

    /** A cancelled move: the destination deletes the copy and lets go of the key, tried a few times. */
    private async clearUp(move: MachineMove, user: User): Promise<void> {
        const clone = MachineClones.clone(move);
        const cleanup = clone.cleanup;
        if (cleanup === undefined || cleanup.state !== 'waiting') return;
        // The receiver or a copy on its way finishes (or is stopped) first, so nothing arrives after.
        const current = await findJob(clone.job);
        if (current !== null && current.isActive() && !(await this.overdue(current))) return;
        const job = await findJob(cleanup.job);
        if (job !== null && job.isActive() && !(await this.overdue(job))) return;
        const to = await toOf(move);
        let tries = cleanup.tries;
        if (job?.state === 'succeeded') {
            await move.forceFill({ clone: { ...clone, cleanup: { state: 'done', job: job.id, tries } }, error: null }).save();

            return;
        }
        if (job !== null && job.state !== 'refused') {
            tries++;
            const failed = tries >= TRIES;
            await move
                .forceFill({
                    clone: { ...clone, cleanup: { state: failed ? 'failed' : 'waiting', job: null, tries } },
                    error: failed
                        ? say(':to couldn’t clear the copy this move sent it: :error Delete /var/lib/serveros/clone on it yourself.', { to: to.name, error: mbSubstr(whyOf(job), 0, 500) })
                        : null,
                })
                .save();

            // Sent again on the next tick.
            return;
        }
        if ((await this.queue.unavailable(to)) !== null) return;
        // Refused, it's tried again on the next tick.
        await refusable(
            async () => {
                const sent = await this.send(to, user, 'clone_cleanup', { type: 'clone_cleanup', public_key: move.public_key ?? '' }, UNITS_TIMEOUT);
                await move.forceFill({ clone: { ...clone, cleanup: { state: 'waiting', job: sent.id, tries } } }).save();
            },
            () => undefined,
        );
    }

    private async fail(move: MachineMove, error: string): Promise<void> {
        await move.forceFill({ state: 'failed', error: mbSubstr(error, 0, 2000) }).save();
    }

    /** A job the machine stopped reporting on: past its time, or quiet while the machine is offline. */
    private async overdue(job: DaemonJob): Promise<boolean> {
        return (
            job.created_at?.lt(now().subSeconds(job.timeoutSecs() + 15 * 60)) === true ||
            (job.isStale() && (await this.queue.unavailable(await job.related<Machine>('machine'))) !== null)
        );
    }

    private async send(machine: Machine, user: User, kind: string, job: Bag, timeout: number): Promise<DaemonJob> {
        const record = await this.queue.queue(machine, user, kind, job, null, timeout);
        this.queued.push(record);

        return record;
    }

    /** The source's records in a connected Cloudflare account point at the address its row has now. */
    private static async repoint(machine: Machine): Promise<void> {
        const { id, workspace_id: workspace } = machine;
        await afterCommit(async () => {
            if (!(await CloudflareDns.make().connected(workspace))) return;
            const domains = new Map<string, string[]>();
            for (const record of await IntegrationDnsRecord.query().where('machine_id', id).get()) {
                domains.set(record.service, [...(domains.get(record.service) ?? []), record.hostname]);
            }
            for (const [service, hostnames] of domains) await PointCloudflareDomains.dispatch(id, service, hostnames);
        });
    }

    /** Each row's settings go to the daemon it has now, once that daemon is ready for them. */
    private static async resend(...machines: Machine[]): Promise<void> {
        const ids = machines.map((m) => m.id);
        await afterCommit(async () => {
            for (const id of ids) await ResendMachineSettings.dispatch(id).delay(now().addSeconds(5));
        });
    }

    /** What the last copies stopped and disabled on the source, exactly as they said, to enable and start on a rollback. */
    private static async stopped(clone: MoveClone): Promise<string[]> {
        const units = new Set<string>();
        for (const job of await DaemonJob.query().whereKey(clone.finals).where('state', 'succeeded').get()) {
            const stopped = job.result?.stopped;
            for (const unit of isArray(stopped) ? values(stopped) : [stopped]) {
                if (typeof unit === 'string' && unit !== '') units.add(unit);
            }
        }

        return [...units];
    }

    /** "unit: why" for each unit a clone_start couldn't start. */
    private static failedUnits(job: DaemonJob): string[] {
        const failed = job.result?.failed;

        return (isArray(failed) ? values(failed) : [])
            .filter((entry): entry is Bag & { unit: string } => isRecord(entry) && typeof entry.unit === 'string')
            .map((entry) => mbSubstr(entry.unit + (typeof entry.error === 'string' ? `: ${entry.error}` : ''), 0, 300));
    }

    /** Ended lately, so there may be something left to clear up. */
    private static leftover(at: Carbon): (query: Builder<MachineMove>) => unknown {
        return (q) => q.whereIn('state', ['cancelled', 'rolled_back']).where('finished_at', '>=', at.subDays(LEFTOVER_DAYS));
    }

    /**
     * Machine moves a job on this machine could move on: under way, or
     * ended lately with something left to clear up.
     */
    private static involving(machineId: number): Promise<MachineMove[]> {
        return MachineMove.query()
            .where('mode', 'machine')
            .where((q) => q.where('from_machine_id', machineId).orWhere('to_machine_id', machineId))
            .where((q) => q.whereIn('state', ['copying', 'switching', 'rolling_back']).orWhere(MachineClones.leftover(now())))
            .get();
    }

    /** The move's clone record: a copy, so a step can change it and save it back. */
    private static clone(move: MachineMove): MoveClone {
        return { ...(move.clone ?? { step: 'receiver', job: null, finals: [], applies: [], swapped: false }) };
    }

    private static async lock(move: MachineMove): Promise<MachineMove> {
        return MachineMove.query().lockForUpdate().findOrFail(move.id);
    }

    private static async record(move: MachineMove, action: string, user: User): Promise<void> {
        const from = await fromOf(move);
        await Activity.record(move.workspace_id, action, from.name, from, user, { to: (await toOf(move)).name, mode: 'machine' });
    }
}
