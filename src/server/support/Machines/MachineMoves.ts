/**
 * App\Support\Machines\MachineMoves (app/Support/Machines/MachineMoves.php).
 *
 * Moves a machine's apps onto another machine, as a record that survives
 * restarts and moves on as the machines report jobs finished (and once a
 * minute from moves:tick). This is a move's "apps" mode; one of the whole
 * machine ("machine" mode) is MachineClones', which every public step here
 * hands it:
 *
 *   copying       each app is deployed on the destination from its last
 *                 deploy, without its domains, and its data is sent over (a
 *                 snapshot the source sends to the destination's backup
 *                 receiver, which the destination restores and checks)
 *   ready         every app runs on the destination with its data
 *   switching     the source's apps are stopped (databases keep running to
 *                 be dumped), and so is what uses the databases on the
 *                 destination; the data is copied again, databases first,
 *                 and the apps are deployed on the destination with their
 *                 domains, which starts them there again
 *   switched      the domains are served by the destination once DNS points
 *                 there; deploys on push and deploy hooks follow the apps
 *   rolling_back  the source's apps start again, retried until they have;
 *                 DNS and the tunnel go back to the source, and the
 *                 destination's copies stop
 *   completed, rolled_back, cancelled or failed
 *
 * The source is only ever stopped, never removed. Each step runs in one
 * transaction, and the jobs it queues are sent only once it commits, so a
 * step that fails part way sends nothing and what a step sent is always on
 * record. The key the source sends data with is allowed in on the
 * destination only while the move needs it.
 *
 *   const moves = MachineMoves.make();
 *   await moves.start(from, to, user);
 */
import { sql } from 'kysely';
import { afterCommit, db, driver, transaction } from '@/server/db';
import { firewallJob } from '@/server/http/controllers/MachineFirewallController';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app as container } from '@/server/laravel/container';
import { __ as say } from '@/server/laravel/translator';
import { isArray, mbSubstr, values } from '@/server/laravel/validation/support';
import { report } from '@/server/log';
import { Deploys } from '@/server/mcp/tools/Deploy/Deploys';
import { Activity } from '@/server/models/Activity';
import { AppDeployHook } from '@/server/models/AppDeployHook';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import { DockerHubApp } from '@/server/models/DockerHubApp';
import { Machine } from '@/server/models/Machine';
import { MachineMove, type MoveHandover, type MovePort, type MoveQuieted, type MoveStopped, type MoveTunnel } from '@/server/models/MachineMove';
import { MachineMoveApp } from '@/server/models/MachineMoveApp';
import { MachineMoveCopy } from '@/server/models/MachineMoveCopy';
import type { User } from '@/server/models/User';
import type { Builder } from '@/server/orm/Builder';
import { isUniqueViolation } from '@/server/support/Auth/GoogleTeamAccess';
import { BackupReceivers } from '@/server/support/Backups/BackupReceivers';
import { ReceiverKey } from '@/server/support/Backups/ReceiverKey';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { Firewall } from '@/server/support/Firewall';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { Placement } from '@/server/support/Projects/Placement';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { CloudflareTunnel } from './CloudflareTunnel';
import { findJob, fromOf, MachineClones, refusable, toOf, whyOf } from './MachineClones';
import { numberOrNull } from './MachineCloneCheck';
import { detailsOf, MachineFile, servicesOn, specOf, type FoundService } from './MachineFile';
import { MachineMoveCheck } from './MachineMoveCheck';

type Bag = Record<string, unknown>;

const DATA_TIMEOUT = 6 * 3600;

/** States the tick moves on. */
const WORKING = ['copying', 'switching', 'rolling_back'];

/** States the source may still send data in: a failed move can be tried again. */
const NEEDS_KEY = ['copying', 'ready', 'switching', 'failed'];

/** Times a tunnel stop or a removal on the destination is tried before it's left to the user. */
const TRIES = 3;

/** The longest a failed try at taking the move's key off the destination waits before the next, in minutes. */
const REVOKE_WAIT_MAX = 24 * 60;

/** How long a sent copy waits for the destination to report the container it's restored into. */
const RESTORE_WAIT_MINUTES = 30;

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
const listed = (value: unknown): unknown[] => (isArray(value) ? values(value) : value == null ? [] : [value]);
const appsOf = (move: MachineMove): Promise<MachineMoveApp[]> => move.related<MachineMoveApp[]>('apps');
const copiesOf = (app: MachineMoveApp): Promise<MachineMoveCopy[]> => app.related<MachineMoveCopy[]>('copies');
const moveOf = (app: MachineMoveApp): Promise<MachineMove> => app.related<MachineMove>('move');
/** Still being worked on, as far as the panel can tell. */
const going = (job: DaemonJob | null): boolean => job !== null && job.isActive() && !job.isStale();
/** Moves to or from the machine. */
const either =
    (id: number) =>
    (q: Builder<MachineMove>): unknown =>
        q.where('from_machine_id', id).orWhere('to_machine_id', id);
/** The app's last deploy on the machine: a copy of its spec, to change. */
const lastSpec = async (machine: Machine, app: string): Promise<Bag | null> => {
    const spec = specOf(await Deploys.lastDeploy(machine, app));

    return spec === null ? null : { ...spec };
};
const splitRule = (rule: string): [number, string] => {
    const [port, proto] = rule.split('/');

    return [Number(port), proto];
};

/**
 * When the last of the jobs ended, to the microsecond. PostgreSQL's timestamp parser here drops the
 * fraction, and a scan from the same second must not pass for one taken after the job: it's read as text there.
 */
async function lastEnded(jobs: DaemonJob[]): Promise<Carbon | null> {
    if (jobs.length === 0) return null;
    if (driver() === 'pgsql') {
        const ids = jobs.map((job) => job.id);
        const row = await sql<{ at: string | null }>`select max(coalesce(finished_at, updated_at))::text as at from daemon_jobs where id in (${sql.join(ids)})`.execute(db());

        return row.rows[0]?.at ? Carbon.parse(row.rows[0].at) : null;
    }

    return jobs.reduce<Carbon | null>((last, job) => {
        const at = job.finished_at ?? job.updated_at;

        return at !== null && (last === null || at.gt(last)) ? at : last;
    }, null);
}

export class MachineMoves {
    static readonly phpClass = 'App\\Support\\Machines\\MachineMoves';

    /** Jobs queued by the step running now. */
    private queued: DaemonJob[] = [];

    /** Settling refused jobs now: a step this starts leaves its own refusals to the tick, so a machine that refuses everything can't loop. */
    private settling = false;

    constructor(
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly check: MachineMoveCheck = new MachineMoveCheck(queue),
        private readonly keys: ReceiverKey = ReceiverKey.make(),
        private readonly dns: CloudflareDns = CloudflareDns.make(),
        private readonly clones: MachineClones = new MachineClones(queue, keys),
    ) {}

    /** A fresh one each time: it remembers the jobs its running step queued, which two requests at once mustn't share. */
    static make(): MachineMoves {
        return container.bound(MachineMoves.phpClass) ? container.make<MachineMoves>(MachineMoves.phpClass) : new MachineMoves();
    }

    /**
     * Whether this panel starts moves (SERVEROS_MOVES): on, off, or "staff" for its admins only,
     * to try them on real machines before anyone else sees them. One under way carries on either way.
     */
    static enabled(user: User | null = null): boolean {
        const setting = config('serveros.moves');
        if (setting === 'staff') return user?.is_admin === true;

        return setting === true || ['1', 'true', 'on', 'yes'].includes(String(setting).trim().toLowerCase());
    }

    static async active(from: Machine): Promise<MachineMove | null> {
        return MachineMove.query().where('from_machine_id', from.id).whereIn('state', MachineMove.ACTIVE).latest('id').first();
    }

    /**
     * Why a move from one machine to the other can't start now: one is
     * already moving, or receiving a move. A machine receives one move at a
     * time, so two moves can't deploy the same app name or port onto it.
     */
    static async busy(from: Machine, to: Machine): Promise<string | null> {
        const moves = await MachineMove.query()
            .whereIn('state', MachineMove.ACTIVE)
            .where((q) => q.whereIn('from_machine_id', [from.id, to.id]).orWhereIn('to_machine_id', [from.id, to.id]))
            .with('from', 'to')
            .orderBy('id')
            .get();
        if (moves.some((m) => m.from_machine_id === from.id)) {
            return say('A move from :from is already under way.', { from: from.name });
        }
        const move = moves[0];
        if (move === undefined) return null;

        const receiver = move.to_machine_id === from.id ? from.name : to.name;
        if (move.from_machine_id === to.id) {
            const names = { to: to.name, other: (await toOf(move)).name };

            return move.whole() ? say(':to is moving to :other. Finish that move first.', names) : say(':to is moving its apps to :other. Finish that move first.', names);
        }
        const names = { from: receiver, other: (await fromOf(move)).name };

        return move.whole()
            ? say(':from is taking everything on :other. Finish that move first.', names)
            : say(':from is receiving apps from :other. Finish that move first.', names);
    }

    /**
     * Why the app can't be deployed on the machine now: a move is copying it
     * from there (a new version would leave the move copying from containers
     * that are gone), switching it over with its writers stopped for the
     * final copy, or it runs on the destination now.
     */
    static async deployRefusal(machine: Machine, app: string | null): Promise<string | null> {
        if (app === null) return null;
        const reason = await MachineMoves.wholeMoveRefusal(machine);
        if (reason !== null) return reason;
        const move = await MachineMove.query()
            .where('mode', 'apps')
            .where('from_machine_id', machine.id)
            .where((q) =>
                q
                    .where((w) => w.where('round', 1).whereIn('state', ['copying', 'ready', 'failed']))
                    .orWhere((w) => w.where('round', 2).whereIn('state', ['switching', 'switched', 'failed'])),
            )
            .whereHas('apps', (q) => q.where('name', app))
            .with('to')
            .first();
        if (move === null) return null;
        const names = { app, to: (await toOf(move)).name, from: machine.name };

        return move.round === 1
            ? say(':app is being copied to :to for a move. Cancel the move before deploying it on :from.', names)
            : say(':app is moving to :to. Finish or roll back the move before deploying it on :from.', names);
    }

    /**
     * Why the app's copies can't change on the machine now: a move is
     * switching it over between this machine and another, has switched it,
     * or is rolling it back, and the move is what starts and stops it there.
     * The autoscaler holds it, and scale jobs are refused.
     */
    static async scalingRefusal(machine: Machine, app: string | null): Promise<string | null> {
        if (app === null) return null;
        const reason = await MachineMoves.wholeMoveRefusal(machine);
        if (reason !== null) return reason;
        const move = await MachineMove.query()
            .where('mode', 'apps')
            .where('round', 2)
            .whereIn('state', ['switching', 'switched', 'rolling_back', 'failed'])
            .where(either(machine.id))
            .whereHas('apps', (q) => q.where('name', app))
            .with('from', 'to')
            .first();

        return move === null
            ? null
            : say(':app is moving from :from to :to. Its copies can change once the move is finished or rolled back.', {
                  app,
                  from: (await fromOf(move)).name,
                  to: (await toOf(move)).name,
              });
    }

    /**
     * Why nothing deploys to, or scales on, a machine a whole-machine move
     * is under way to or from: everything on the destination is replaced by
     * the copy (and once switched over, it's the old machine, kept to roll
     * back to), and the source has stopped what writes while it switches
     * over or rolls back. Once switched over, the source is the new machine.
     */
    private static async wholeMoveRefusal(machine: Machine): Promise<string | null> {
        const move = await MachineMove.query().where('mode', 'machine').whereIn('state', MachineMove.ACTIVE).where(either(machine.id)).with('from', 'to').latest('id').first();
        if (move === null) return null;
        const names = { from: (await fromOf(move)).name, to: (await toOf(move)).name };
        if (move.to_machine_id === machine.id) {
            return say(':to is taking everything on :from in a move. Deploy on it once the move is finished, rolled back or cancelled.', names);
        }

        return move.round === 2 && ['switching', 'rolling_back', 'failed'].includes(move.state)
            ? say(':from is switching over to :to in a move. Try again once it has switched over or rolled back.', names)
            : null;
    }

    /** Why the machine can't be removed now: a move to or from it is under way, and removing it would lose the move. */
    static async blocksRemoval(machine: Machine): Promise<string | null> {
        const move = await MachineMoves.underWay(machine);

        return move === null
            ? null
            : say('A move from :from to :to is under way. Finish, roll back or cancel it before removing :machine.', {
                  from: (await fromOf(move)).name,
                  to: (await toOf(move)).name,
                  machine: machine.name,
              });
    }

    /**
     * Why the machine can't go to another workspace now: a move to or from
     * it is under way, and the move and its jobs stay with this workspace.
     */
    static async blocksWorkspaceMove(machine: Machine): Promise<string | null> {
        const move = await MachineMoves.underWay(machine);

        return move === null
            ? null
            : say('A move from :from to :to is under way. Finish, roll back or cancel it before moving :machine to another workspace.', {
                  from: (await fromOf(move)).name,
                  to: (await toOf(move)).name,
                  machine: machine.name,
              });
    }

    /**
     * The Cloudflare Tunnel a switch-over is moving for the machine, as its
     * source or its destination: its apps' records stay on that tunnel the
     * whole time, whichever machine runs it at the moment. A deploy with
     * domains on the destination goes out before the tunnel has moved there,
     * and the source gives the tunnel up before a rollback brings it back.
     */
    static async tunnelThrough(machine: Machine): Promise<string | null> {
        const move = await MachineMove.query().whereIn('state', MachineMove.ACTIVE).where('round', 2).whereNotNull('tunnel').where(either(machine.id)).latest('id').first();
        const token = move?.tunnel_token;

        return typeof token === 'string' ? CloudflareTunnel.tunnelId(token) : null;
    }

    /** The move to or from the machine that's under way, if any. */
    private static async underWay(machine: Machine): Promise<MachineMove | null> {
        return MachineMove.query().whereIn('state', MachineMove.ACTIVE).where(either(machine.id)).with('from', 'to').first();
    }

    /**
     * Starts a move of the whole machine ("machine") or only its apps
     * ("apps"). Without a mode, it's the whole machine when the check says
     * it can be, and only the apps otherwise.
     */
    async start(from: Machine, to: Machine, user: User, mode: string | null = null): Promise<MachineMove> {
        if (!MachineMoves.enabled(user)) throw new RuntimeException(say('Moving apps isn’t turned on for this panel.'));
        const reason = await MachineMoves.busy(from, to);
        if (reason !== null) throw new RuntimeException(reason);
        const check = await this.check.run(from, to);
        const whole = (mode ?? check.mode) === 'machine';
        const { ready, blocking } = whole ? check.machine : check;
        if (!ready) throw new RuntimeException(blocking[0] ?? say('This move can’t start yet.'));

        let move: MachineMove;
        try {
            if (whole) return await (await this.clones.start(from, to, user)).refresh();
            move = await this.step(() => this.begin(from, to, user));
        } catch (e) {
            if (!isUniqueViolation(e)) throw e;
            throw new RuntimeException(say('A move from :from is already under way.', { from: from.name }));
        }

        await this.advance(move);

        return move.refresh();
    }

    /** Puts a move of the apps on record, and sends its first jobs. */
    private async begin(from: Machine, to: Machine, user: User): Promise<MachineMove> {
        // Both machines are locked, so two starts at once, or A to B
        // beside B to A, can't both get past this check.
        await MachineMoves.lockPair(from, to);
        const reason = await MachineMoves.busy(from, to);
        if (reason !== null) throw new RuntimeException(reason);

        const move = await MachineMove.query().create({
            workspace_id: from.workspace_id,
            from_machine_id: from.id,
            to_machine_id: to.id,
            user_id: user.id,
            state: 'copying',
        });
        if (Firewall.report(to) !== null) {
            // A port already open there is left as it is, now and when the move is undone.
            const open = await MachineFile.openedPorts(to);
            const firewall = (await MachineFile.openedPorts(from)).map((rule): MovePort => ({
                rule,
                state: open.includes(rule) || MachineMoves.allowedOn(to, rule) ? 'opened' : 'waiting',
                job: null,
                error: null,
            }));
            await move.forceFill({ firewall }).save();
        }
        for (const app of await MachineFile.apps(from)) {
            const row = await move.apps().create({ name: app.name, source: app.source, state: 'deploying' });
            for (const service of await MachineMoves.dataOf(from, app.name)) await row.copies().create({ ...service, state: 'waiting' });
        }

        if (await move.copies().exists()) await this.setUpReceiver(move, user);
        const apps = await appsOf(move);
        for (const app of apps) await this.deploy(move, app, user, false);
        await Activity.record(move.workspace_id, 'machine.move_start', from.name, from, user, { to: to.name, apps: apps.length });

        return move;
    }

    /**
     * A tunnel on the source needs its token: the panel keeps none once the
     * tunnel has started, so it's pasted here and kept with the move until
     * the move is over.
     */
    async switchOver(move: MachineMove, user: User, tunnelToken: string | null = null): Promise<void> {
        if (move.whole()) return this.clones.switchOver(move, user);
        // What's stopped is recorded in the same transaction as the stops,
        // which go out only once it commits: a failure part way sends none.
        await this.step(async () => {
            const locked = await MachineMoves.lock(move);
            if (locked.state !== 'ready') throw new RuntimeException(say('Only a move that’s ready can switch over.'));
            const [from, to, apps] = [await fromOf(locked), await toOf(locked), await appsOf(locked)];
            for (const machine of [from, to]) {
                const reason = await this.queue.unavailableReason(machine, 'deploy');
                if (reason !== null) throw new RuntimeException(say(reason[0], reason[1]));
            }
            // A deploy still on its way on the source would start an app
            // again after its writers stopped; new ones are refused from here.
            const deploying = (
                await DaemonJob.query()
                    .where('machine_id', locked.from_machine_id)
                    .where('kind', 'deploy')
                    .whereIn(
                        'service',
                        apps.map((app) => app.name),
                    )
                    .whereIn('state', ['queued', 'running'])
                    .get()
            ).find((job) => !job.isStale());
            if (deploying !== undefined) {
                throw new RuntimeException(say(':app is being deployed on :from. Switch over once that has finished.', { app: deploying.service ?? '', from: from.name }));
            }
            // The final copy is from the containers the first one came from:
            // one a rollback or a deploy has replaced since can't be copied.
            for (const app of apps) {
                for (const copy of await copiesOf(app)) {
                    if ((await MachineMoves.keyOf(from, copy.container)) === null) {
                        throw new RuntimeException(
                            say(':container on :from has changed since the move started, so its data can’t be copied from it. Cancel the move and start it again.', {
                                container: copy.container,
                                from: from.name,
                            }),
                        );
                    }
                }
            }
            let tunnel: MoveTunnel | null = null;
            if (CloudflareTunnel.active(from)) {
                tunnel = { state: 'pending', job: null, tries: 0 };
                if (!CloudflareTunnel.supported(to)) {
                    throw new RuntimeException(
                        say(':to’s daemon can’t run :from’s Cloudflare Tunnel yet. It updates itself, or run “sudo serverosd update” on it.', { to: to.name, from: from.name }),
                    );
                }
                const id = tunnelToken === null ? null : CloudflareTunnel.tunnelId(tunnelToken);
                if (id === null) throw new RuntimeException(say('Paste the token of :from’s Cloudflare Tunnel, so the tunnel moves with the apps.', { from: from.name }));
                const known = from.tunnel?.tunnel_id;
                if (typeof known === 'string' && known !== id) throw new RuntimeException(say('That token is for another tunnel, not the one on :from.', { from: from.name }));
            }

            // Writers stop first, so the final copy has everything they wrote;
            // databases keep running, since they're dumped while they run.
            const stopped: MoveStopped[] = [];
            for (const app of apps) {
                for (const service of [...(await MachineMoves.containers(from, app.name)), ...(await MachineMoves.scaledCopies(from, app.name))]) {
                    if (MachineMoveCopy.dumps(detailsOf(service).backup) || service.status !== 'running') continue;
                    stopped.push({ key: service.key, job: await this.act(from, user, service.key, 'stop'), start: null, error: null });
                }
            }

            // The final copy's databases are restored into while the copies
            // deployed at the start still run on the destination, connected
            // to them: the restore can't drop a database in use, and the rows
            // already there clash with the ones it brings. So everything else
            // of the moved apps there stops first. The deploys with domains
            // start them again once the databases are back.
            const quieted: MoveQuieted[] = [];
            for (const key of await MachineMoves.writersOn(to, locked)) quieted.push({ key, job: await this.act(to, user, key, 'stop') });

            // As if a person had stopped them: nothing scales them up again
            // there, during the move or once it's finished.
            for (const app of apps) await AppScaling.markStopped(from, app.name, true);

            await locked.copies().update({ state: 'waiting', round: 2, backup_job_id: null, restore_job_id: null, snapshot: null, received: null, error: null });
            await locked
                .forceFill({
                    state: 'switching',
                    round: 2,
                    stopped,
                    destination_stopped: quieted,
                    tunnel,
                    tunnel_token: tunnel === null ? null : tunnelToken,
                    handover: await this.holdPushes(locked),
                    error: null,
                })
                .save();
            await MachineMoves.record(locked, 'machine.move_switch', user);
        });

        await this.advance(move);
    }

    /**
     * Starts the source's apps again, and keeps trying until each has: a
     * source that's offline now gets them started once it's back. DNS and
     * the tunnel go back to the source, the destination's copies lose their
     * domains and stop (they're kept, with anything written to them since
     * the switch-over), and the ports the move opened there close.
     */
    async rollBack(move: MachineMove, user: User): Promise<void> {
        if (move.whole()) return this.clones.rollBack(move, user);
        await this.step(async () => {
            const locked = await MachineMoves.lock(move);
            if (!['switching', 'switched', 'failed'].includes(locked.state) || locked.round !== 2) throw new RuntimeException(say('This move can’t be rolled back.'));
            await locked
                .forceFill({
                    state: 'rolling_back',
                    error: null,
                    stopped: (locked.stopped ?? []).map((s): MoveStopped => ({ key: s.key, job: s.job, start: null, error: null })),
                    // The destination's copies stop again at the end of the rollback.
                    destination_stopped: null,
                    firewall: MachineMoves.unopened(locked.firewall),
                })
                .save();
            await this.giveBackPushes(locked);
            await MachineMoves.record(locked, 'machine.move_rollback', user);
        });

        await this.advance(move);
    }

    async finish(move: MachineMove, user: User): Promise<void> {
        if (move.whole()) return this.clones.finish(move, user);
        await this.step(async () => {
            const locked = await MachineMoves.lock(move);
            if (locked.state !== 'switched') throw new RuntimeException(say('Only a move that has switched over can be finished.'));
            await locked.forceFill({ state: 'completed', finished_at: now() }).save();
            await this.revoke(locked, user);
            await MachineMoves.record(locked, 'machine.move_finish', user);
        });
    }

    /**
     * Stops a move before the switch-over, and removes what it deployed on
     * the destination (with the data copied there) and closes the ports it
     * opened there, so trying again starts clean. Nothing on the source
     * changes.
     */
    async cancel(move: MachineMove, user: User): Promise<void> {
        if (move.whole()) return this.clones.cancel(move, user);
        await this.step(async () => {
            const locked = await MachineMoves.lock(move);
            if (!['copying', 'ready', 'failed'].includes(locked.state) || locked.round !== 1) {
                throw new RuntimeException(say('A move that has started switching over is rolled back instead.'));
            }
            await locked.forceFill({ state: 'cancelled', finished_at: now(), firewall: MachineMoves.unopened(locked.firewall) }).save();
            for (const app of await appsOf(locked)) {
                if (app.deploy_job_id !== null) await app.forceFill({ state: 'removing', error: null }).save();
            }
            await this.revoke(locked, user);
            await MachineMoves.record(locked, 'machine.move_cancel', user);
        });

        await this.cleanUp(move);
    }

    async retry(move: MachineMove, user: User): Promise<void> {
        if (move.whole()) return this.clones.retry(move, user);
        await this.step(async () => {
            const locked = await MachineMoves.lock(move);
            if (locked.state !== 'failed') throw new RuntimeException(say('Only a move that failed can be tried again.'));
            await locked.forceFill({ state: locked.round === 1 ? 'copying' : 'switching', error: null }).save();

            if (locked.receiver_state === 'failed') await this.setUpReceiver(locked, user);
            if (locked.round === 2) {
                await locked.forceFill({ stopped: await this.stopAgain(await fromOf(locked), locked.stopped ?? [], user) }).save();
                await locked.forceFill({ destination_stopped: await this.stopAgain(await toOf(locked), locked.destination_stopped ?? [], user) }).save();
                // A tunnel step that failed is sent again on the next pass.
                const tunnel = locked.tunnel;
                const job = await findJob(tunnel?.job);
                if (tunnel !== null && ['starting', 'stopping_source'].includes(tunnel.state) && job?.state !== 'succeeded' && !going(job)) {
                    await locked.forceFill({ tunnel: { state: tunnel.state, job: null, tries: 0 } }).save();
                }
            }
            for (const app of await appsOf(locked)) {
                const copies = await copiesOf(app);
                for (const copy of copies) {
                    if (copy.state === 'failed') await copy.forceFill({ state: copy.received !== null ? 'sent' : 'waiting', error: null }).save();
                }
                if (app.state !== 'failed') continue;
                if ((await findJob(app.deploy_job_id))?.state === 'succeeded') {
                    await app.forceFill({ state: locked.round === 1 ? 'deployed' : 'ready', error: null }).save();
                } else {
                    await this.deploy(locked, app, user, locked.round === 2 && copies.every((c) => c.state === 'copied'));
                }
            }
            await MachineMoves.record(locked, 'machine.move_retry', user);
        });

        await this.advance(move);
    }

    async jobFinished(job: DaemonJob): Promise<void> {
        if (job.isActive()) return;
        if (MachineClones.KINDS.includes(job.kind)) return this.clones.jobFinished(job);
        const ok = job.state === 'succeeded';
        const error = mbSubstr(whyOf(job), 0, 1000);
        const moves = new Map<number, MachineMove>();
        const cleanUps = new Map<number, MachineMove>();

        // A job's result is applied only while its row is still waiting on
        // it: the gateway and the tick can both report the same job, and a
        // second report must not undo a step the first one led to.
        for (const move of await MachineMove.query().where('receiver_job_id', job.id).where('receiver_state', 'setting_up').get()) {
            const change = ok
                ? { receiver_state: 'ready', host_key: typeof job.result?.host_key === 'string' ? mbSubstr(job.result.host_key, 0, 1000) : null }
                : { receiver_state: 'failed', error: say(':to couldn’t be set up to receive data: :error', { to: (await toOf(move)).name, error }) };
            if ((await MachineMove.query().whereKey(move.id).where('receiver_job_id', job.id).where('receiver_state', 'setting_up').update(change)) > 0) moves.set(move.id, move);
        }
        // The key is gone only once the destination says so; otherwise the tick takes it off again.
        if (ok) {
            for (const move of await MachineMove.query().where('receiver_job_id', job.id).where('receiver_state', 'revoking').get()) await this.revoked(move);
        }
        for (const app of await MachineMoveApp.query().where('deploy_job_id', job.id).get()) {
            const move = await moveOf(app);
            if (app.state === 'deploying' || app.state === 'deploying_domains') {
                await MachineMoveApp.query()
                    .whereKey(app.id)
                    .where('deploy_job_id', job.id)
                    .where('state', app.state)
                    .update(ok ? { state: app.state === 'deploying' ? 'deployed' : 'switched', error: null } : { state: 'failed', error });
            } else if (app.state === 'removing_domains') {
                await this.domainsRemoved(app, ok ? null : error);
            } else if (app.state === 'removing') {
                cleanUps.set(app.machine_move_id, move);
            }
            moves.set(app.machine_move_id, move);
        }
        const applyTo = async (column: string, state: string, change: Bag): Promise<void> => {
            for (const copy of await MachineMoveCopy.query().where(column, job.id).where('state', state).get()) {
                if ((await MachineMoveCopy.query().whereKey(copy.id).where(column, job.id).where('state', state).update(change)) > 0) {
                    const move = await moveOf(await copy.related<MachineMoveApp>('app'));
                    moves.set(move.id, move);
                }
            }
        };
        const received = ok ? MachineMoves.receivedPath(job) : null;
        await applyTo(
            'backup_job_id',
            'sending',
            received !== null
                ? { state: 'sent', snapshot: mbSubstr(String(job.result?.snapshot), 0, 80), received, bytes: numberOrNull(job.result?.bytes) }
                : { state: 'failed', error: ok ? say('The machine didn’t say where it sent the data.') : error },
        );
        await applyTo('restore_job_id', 'restoring', ok ? { state: 'copied', error: null } : { state: 'failed', error });

        const cancelledTo = () => MachineMove.query().where('mode', 'apps').where('state', 'cancelled').where('to_machine_id', job.machine_id);
        if (job.kind === 'firewall_rule') {
            for (const move of await cancelledTo().whereNotNull('firewall').where('finished_at', '>=', now().subDays(1)).get()) cleanUps.set(move.id, move);
        }
        if (job.kind === 'service_remove') {
            for (const move of await cancelledTo()
                .whereHas('apps', (q) => q.where('state', 'removing'))
                .get()) {
                cleanUps.set(move.id, move);
            }
        }
        if (['service_action', 'firewall_rule', CloudflareTunnel.KIND].includes(job.kind)) {
            // The source's apps stopping or starting, ports opening, or the tunnel moving.
            for (const move of await MachineMove.query().where('mode', 'apps').whereIn('state', WORKING).where(either(job.machine_id)).get()) moves.set(move.id, move);
        }

        for (const move of moves.values()) await this.advance(move);
        for (const move of cleanUps.values()) await this.cleanUp(move);
    }

    /**
     * A machine's daemon said hello. A whole-machine move waiting for its
     * destination to come back from its restart moves on: the destination
     * takes the source's row, which is returned as the row the daemon is.
     */
    async saidHello(machine: Machine): Promise<Machine> {
        return this.clones.saidHello(machine);
    }

    async tick(at: Carbon): Promise<void> {
        await this.clones.tick(at);

        for (const move of await MachineMove.query().where('mode', 'apps').whereIn('state', WORKING).get()) {
            for (const [id, timeout] of await this.inFlight(move)) {
                const job = await findJob(id);
                if (job === null) {
                    await this.jobGone(id, say('The job is gone. Try the move again.'));
                } else if (!job.isActive()) {
                    await this.jobFinished(job);
                } else if (job.created_at?.lt(at.subSeconds(timeout + 15 * 60))) {
                    await this.jobGone(id, say(':machine didn’t report the job finishing.', { machine: (await job.related<Machine>('machine')).name }));
                }
            }
            await this.advance(move);
        }

        // What a cancelled move deployed, removed once the destination can,
        // and the ports it opened there, closed.
        const cancelled = await MachineMove.query()
            .where('mode', 'apps')
            .where('state', 'cancelled')
            .where((q) => q.whereHas('apps', (w) => w.where('state', 'removing')).orWhere((w) => w.whereNotNull('firewall').where('finished_at', '>=', at.subDays(1))))
            .get();
        for (const move of cancelled) await this.cleanUp(move);

        // Keys a move no longer needs that are still allowed in: the
        // destination was offline, or its removal failed or never finished.
        const revoking = await MachineMove.query()
            .where('mode', 'apps')
            .whereNotIn('state', NEEDS_KEY)
            .whereIn('receiver_state', ['setting_up', 'ready', 'failed', 'revoking'])
            .get();
        for (const move of revoking) {
            const owner = await MachineClones.actor(move);
            if (owner !== null) await this.step(async () => this.revoke(await MachineMoves.lock(move), owner));
        }
    }

    static async present(move: MachineMove): Promise<Bag> {
        await move.loadMissing('from', 'to', 'apps.copies');
        const [from, to, apps] = [await fromOf(move), await toOf(move), await appsOf(move)];
        let domains: string[] = [];
        for (const app of apps) domains.push(...listed((await lastSpec(from, app.name))?.domains).map(String));

        const whole = move.whole() ? await MachineClones.present(move) : null;
        if (whole !== null && whole.domains !== null) domains = [...whole.domains.cloudflare, ...whole.domains.manual];

        const shown = [];
        for (const app of apps) {
            shown.push({
                name: app.name,
                state: app.state,
                error: app.error,
                copies: (await copiesOf(app)).map((copy) => ({ container: copy.container, method: copy.method, state: copy.state, bytes: copy.bytes, error: copy.error })),
            });
        }

        return {
            id: move.id,
            mode: move.mode,
            state: move.state,
            round: move.round,
            error: move.error,
            from: { id: from.id, name: from.name, address: from.ip_address },
            to: { id: to.id, name: to.name, address: to.ip_address },
            domains: [...new Set(domains)],
            stopped: (move.stopped ?? []).length,
            firewall: (move.firewall ?? []).map((e) => ({ rule: e.rule, state: e.state, error: e.error })),
            tunnel: move.tunnel?.state ?? null,
            // The switch-over moves the source's tunnel, with a token pasted for it.
            asksTunnelToken: whole === null && move.state === 'ready' && CloudflareTunnel.active(from),
            // A whole machine's copy, switch-over and swap.
            clone: whole,
            startedAt: move.created_at?.toIso8601String() ?? null,
            switchedAt: move.switched_at?.toIso8601String() ?? null,
            finishedAt: move.finished_at?.toIso8601String() ?? null,
            apps: shown,
            can: {
                switch: move.state === 'ready',
                rollBack: ['switching', 'switched', 'failed'].includes(move.state) && move.round === 2,
                finish: move.state === 'switched',
                cancel: ['copying', 'ready', 'failed'].includes(move.state) && move.round === 1,
                retry: move.state === 'failed',
            },
        };
    }

    /**
     * Runs one step of a move in a transaction, with the jobs it queues sent
     * to their machines only once it commits. A job the gateway refuses then
     * is finished at once, so the move notices without waiting for the tick.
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

    /** Locks both machines, and refuses when one was removed or left the workspace since the move was checked. */
    static async lockPair(from: Machine, to: Machine): Promise<void> {
        const locked = await Machine.query().whereKey([from.id, to.id]).orderBy('id').lockForUpdate().get();
        if (locked.length !== 2 || locked.some((machine) => machine.workspace_id !== from.workspace_id)) {
            throw new RuntimeException(say('This move can’t start yet.'));
        }
    }

    private static async lock(move: MachineMove): Promise<MachineMove> {
        return MachineMove.query().lockForUpdate().findOrFail(move.id);
    }

    private static async record(move: MachineMove, action: string, user: User): Promise<void> {
        const from = await fromOf(move);
        await Activity.record(move.workspace_id, action, from.name, from, user, { to: (await toOf(move)).name });
    }

    private async send(machine: Machine, user: User, kind: string, job: Bag, service: string | null, timeout = 300): Promise<DaemonJob> {
        const record = await this.queue.queue(machine, user, kind, job, service, timeout);
        this.queued.push(record);

        return record;
    }

    /** Starts or stops one service on the machine: the job's id. */
    private async act(machine: Machine, user: User, key: string, action: 'start' | 'stop'): Promise<string> {
        return (await this.send(machine, user, 'service_action', { type: 'service_action', service: key, action }, key)).id;
    }

    private async advance(stale: MachineMove): Promise<void> {
        await this.step(async () => {
            const move = await MachineMove.query().lockForUpdate().find(stale.id);
            if (move === null || move.whole() || !WORKING.includes(move.state)) return;
            const user = await MachineClones.actor(move);
            if (user === null) return;
            if (move.state === 'rolling_back') return this.advanceRollback(move, user);
            if (move.receiver_state === 'failed') {
                await move.forceFill({ state: 'failed' }).save();

                return;
            }
            if (move.round === 2) {
                const source = await this.stops(move.stopped);
                if (source !== 'done') {
                    if (source === 'failed') {
                        const error = say('Some of :from’s apps couldn’t be stopped for the final copy. Try again, or roll back to start them again.', { from: (await fromOf(move)).name });
                        await move.forceFill({ state: 'failed', error }).save();
                    }

                    return;
                }
                const destination = await this.stops(move.destination_stopped);
                if (destination !== 'done') {
                    if (destination === 'failed') {
                        const error = say('Some of the apps on :to couldn’t be stopped before the final copy restores their databases. Try again, or roll back.', {
                            to: (await toOf(move)).name,
                        });
                        await move.forceFill({ state: 'failed', error }).save();
                    }

                    return;
                }
            }

            if (move.round === 1) await this.advanceFirewall(move, user);
            for (const app of await appsOf(move)) await this.advanceApp(move, app, user);
            await this.settle(move, user);
        });
    }

    /** Opens the source's ports on the destination one at a time; a port that won't open is reported, not fatal. */
    private async advanceFirewall(move: MachineMove, user: User): Promise<void> {
        const entries = [...(move.firewall ?? [])];
        for (const [i, entry] of entries.entries()) {
            if (entry.state !== 'opening') continue;
            const job = await findJob(entry.job);
            if (going(job)) return;
            entries[i] =
                job?.state === 'succeeded'
                    ? { ...entry, state: 'opened', error: null }
                    : { ...entry, state: 'failed', error: mbSubstr(String(job?.error?.message ?? say('The port couldn’t be opened.')), 0, 500) };
        }
        const next = entries.findIndex((entry) => entry.state === 'waiting');
        if (next !== -1) {
            const entry = entries[next];
            const to = await toOf(move);
            entries[next] = await refusable<MovePort>(
                async () => {
                    const job = await this.send(to, user, 'firewall_rule', firewallJob('open', ...splitRule(entry.rule)), null, 120);
                    await Activity.record(move.workspace_id, 'machine.firewall', to.name, to, user, { action: 'open', port: entry.rule });

                    return { ...entry, state: 'opening', job: job.id };
                },
                (message) => ({ ...entry, state: 'failed', error: message }),
            );
        }
        await move.forceFill({ firewall: entries }).save();
    }

    /**
     * Moves the source's Cloudflare Tunnel once the apps have their domains:
     * started on the destination with the same token first, so traffic always
     * has somewhere to go, then stopped on the source. True once it's moved.
     */
    private async advanceTunnel(move: MachineMove, user: User): Promise<boolean> {
        const tunnel = move.tunnel;
        if (tunnel === null || tunnel.state === 'moved') return true;
        const job = await findJob(tunnel.job);
        if (going(job)) return false;
        if (tunnel.job !== null && job?.state !== 'succeeded') {
            const error = say('The Cloudflare Tunnel couldn’t be moved: :error', { error: String(job?.error?.message ?? say('the job didn’t finish')) });
            await move.forceFill({ state: 'failed', error }).save();

            return false;
        }

        // A step with no job yet (the first, or one a retry sends again) is
        // sent; a step that succeeded moves on to the next.
        const next = tunnel.state === 'pending' ? 'starting' : tunnel.job === null ? tunnel.state : tunnel.state === 'starting' ? 'stopping_source' : 'moved';

        return refusable<boolean>(
            async () => {
                const sent =
                    next === 'starting'
                        ? await this.send(await toOf(move), user, CloudflareTunnel.KIND, { type: 'tunnel', action: 'up', token: move.tunnel_token ?? '' }, null, 600)
                        : next === 'stopping_source'
                          ? await this.send(await fromOf(move), user, CloudflareTunnel.KIND, { type: 'tunnel', action: 'down' }, null, 600)
                          : null;
                await move.forceFill({ tunnel: { state: next, job: sent?.id ?? null, tries: 0 } satisfies MoveTunnel }).save();

                return next === 'moved';
            },
            async (message) => {
                await move.forceFill({ state: 'failed', error: message }).save();

                return false;
            },
        );
    }

    private async advanceApp(move: MachineMove, app: MachineMoveApp, user: User): Promise<void> {
        if (app.state !== (move.round === 1 ? 'deployed' : 'ready')) return;
        const copies = await copiesOf(app);
        for (const copy of copies) await this.advanceCopy(move, copy, user);
        if (!copies.every((c) => c.state === 'copied')) return;
        if (move.round === 1) {
            await app.forceFill({ state: 'ready' }).save();
        } else if (await MachineMoves.databasesBack(move)) {
            // A deploy starts the app, which mustn't reach a database still being restored.
            await this.deploy(move, app, user, true);
        }
    }

    private static async allCopies(move: MachineMove): Promise<MachineMoveCopy[]> {
        const copies: MachineMoveCopy[] = [];
        for (const app of await appsOf(move)) copies.push(...(await copiesOf(app)));

        return copies;
    }

    /** Whether the final copy has restored every database the move copies. */
    private static async databasesBack(move: MachineMove): Promise<boolean> {
        return (await MachineMoves.allCopies(move)).every((c) => !MachineMoveCopy.dumps(c.method) || c.state === 'copied');
    }

    private async advanceCopy(move: MachineMove, copy: MachineMoveCopy, user: User): Promise<void> {
        const [from, to] = [await fromOf(move), await toOf(move)];
        const fail = async (error: string): Promise<void> => {
            await copy.forceFill({ state: 'failed', error }).save();
        };
        if (copy.state === 'waiting' && move.receiver_state === 'ready') {
            await refusable(async () => {
                const job = await this.send(
                    from,
                    user,
                    'backup_to',
                    {
                        type: 'backup_to',
                        service: (await MachineMoves.keyOf(from, copy.container)) ?? copy.service,
                        reason: 'move',
                        prefix: `moves/${move.id}`,
                        destination: MachineMoves.destination(move, to),
                    },
                    copy.service,
                    DATA_TIMEOUT,
                );
                await copy.forceFill({ state: 'sending', backup_job_id: job.id, error: null }).save();
            }, fail);
        }

        if (copy.state !== 'sent') return;
        // Files are restored with their container stopped, which the machine
        // starts again after: in the final copy, only once the databases are back.
        if (move.round === 2 && !MachineMoveCopy.dumps(copy.method) && !(await MachineMoves.databasesBack(move))) return;
        const key = await MachineMoves.keyOf(to, copy.container);
        if (key === null) {
            // The destination hasn't reported its copy of the container
            // yet. One that never shows up fails the copy, so it can be
            // tried again or the move rolled back, instead of waiting.
            if (copy.updated_at !== null && copy.updated_at.lt(now().subMinutes(RESTORE_WAIT_MINUTES))) {
                return fail(say(':container never showed up on :to, so its data couldn’t be restored there.', { container: copy.container, to: to.name }));
            }
            await this.queue.rescan(to, user);

            return;
        }
        await refusable(async () => {
            const job = await this.send(to, user, 'restore', { type: 'restore', service: key, snapshot: copy.snapshot, received: copy.received }, key, DATA_TIMEOUT);
            await copy.forceFill({ state: 'restoring', restore_job_id: job.id }).save();
        }, fail);
    }

    private async settle(move: MachineMove, user: User): Promise<void> {
        await move.load('apps.copies');
        const apps = await appsOf(move);
        const failedApp = apps.find((a) => a.state === 'failed');
        const failedCopy = failedApp === undefined ? (await MachineMoves.allCopies(move)).find((c) => c.state === 'failed') : undefined;
        const failed = failedApp ?? failedCopy;
        if (failed !== undefined) {
            const error = say(':name: :error', { name: failedApp?.name ?? failedCopy?.container ?? '', error: failed.error ?? '' });
            await move.forceFill({ state: 'failed', error }).save();

            return;
        }

        const opening = (move.firewall ?? []).some((e) => ['waiting', 'opening'].includes(e.state));
        if (move.round === 1 && !opening && apps.every((a) => a.state === 'ready')) {
            // Ready once the destination says every app's containers are running.
            const to = await toOf(move);
            for (const app of apps) {
                const running = await MachineMoves.containers(to, app.name);
                if (running.length === 0 || running.some((s) => s.status !== 'running')) {
                    await this.queue.rescan(to, user);

                    return;
                }
            }
            await move.forceFill({ state: 'ready' }).save();
        }

        if (move.round === 2 && apps.every((a) => a.state === 'switched')) {
            if (!(await this.advanceTunnel(move, user))) return;
            await move.forceFill({ state: 'switched', switched_at: now(), handover: await this.handOver(move) }).save();
            await this.revoke(move, user);
        }
    }

    /**
     * One pass of a rollback. Done once every container the switch stopped
     * has started, the tunnel is back on the source, and no app on the
     * destination is still between deploys. A source that can't be reached
     * is tried again on every pass; a start the source tried and failed is
     * reported, not tried forever.
     */
    private async advanceRollback(move: MachineMove, user: User): Promise<void> {
        let done = true;
        const problems: string[] = [];
        const [from, to, apps] = [await fromOf(move), await toOf(move), await appsOf(move)];
        const offline = await this.queue.unavailable(from);

        const stopped = (move.stopped ?? []).map((entry) => ({ ...entry }));
        for (const entry of stopped) {
            const job = await findJob(entry.start);
            if (job?.state === 'succeeded' || (entry.error ?? null) !== null) continue;
            if (going(job)) {
                done = false;
                continue;
            }
            if (job?.state === 'failed') {
                entry.error = mbSubstr(String(job.error?.message ?? say('It didn’t start.')), 0, 500);
                continue;
            }
            done = false;
            // A stop still on its way could finish after a start sent now, as
            // the machine runs jobs side by side, and leave it stopped.
            if (offline !== null || going(await findJob(entry.job))) continue;
            await refusable(
                async () => {
                    entry.start = await this.act(from, user, entry.key, 'start');
                },
                (message) => {
                    problems.push(message);
                },
            );
        }
        await move.forceFill({ stopped }).save();

        if (!(await this.tunnelBack(move, user, offline))) done = false;

        for (const app of apps) {
            if (['deploying_domains', 'removing_domains'].includes(app.state)) {
                // A deploy still on its way finishes first, so it can't take the domains back after.
                done = false;
            } else if (app.state === 'switched' || (app.state === 'failed' && app.deploy_job_id !== null)) {
                await this.removeDomains(move, app, user);
                if ((app.state as string) === 'removing_domains') done = false;
            }
        }
        // Then the copies on the destination stop, and the ports the move opened there close.
        const settled = !apps.some((a) => ['deploying_domains', 'removing_domains'].includes(a.state));
        if (!settled || !(await this.stopCopies(move, user, problems))) done = false;
        if (!(await this.closePorts(move, user, problems))) done = false;

        if (offline !== null && !done) problems.push(say(':from is offline. Its apps are started once it’s back.', { from: from.name }));
        const failed = stopped.filter((s) => (s.error ?? null) !== null).map((s) => `${s.key}: ${s.error}`);
        if (failed.length > 0) problems.push(say('These didn’t start on :from, so start them from their pages: :list', { from: from.name, list: failed.join('; ') }));
        if (typeof move.tunnel?.error === 'string') problems.push(move.tunnel.error);
        problems.push(...apps.map((app) => app.error).filter((e): e is string => Boolean(e)));
        const error = problems.length === 0 ? null : mbSubstr([...new Set(problems)].join(' '), 0, 2000);

        await move.forceFill(done ? { state: 'rolled_back', finished_at: now(), error } : { error }).save();
        if (done) {
            // Running on the source again, as when a person starts them, and
            // stopped on the destination, as when a person stops them.
            for (const app of apps) {
                await AppScaling.markStopped(from, app.name, false);
                await AppScaling.markStopped(to, app.name, true);
            }
            await this.revoke(move, user);
        }
    }

    /**
     * Puts the tunnel back on the source: started there first (returning),
     * then stopped on the destination (leaving), which is waited for, so
     * the destination doesn't keep answering for the domains. A stop that
     * fails is tried again; one that can't go through is reported.
     * True once it's back.
     */
    private async tunnelBack(move: MachineMove, user: User, offline: string | null): Promise<boolean> {
        const tunnel = move.tunnel;
        if (tunnel === null || !['starting', 'stopping_source', 'moved', 'returning', 'leaving'].includes(tunnel.state)) return true;
        const job = await findJob(tunnel.job);
        if (going(job)) return false;
        const [from, to] = [await fromOf(move), await toOf(move)];
        const returned = async (error?: string): Promise<true> => {
            await move.forceFill({ tunnel: { state: 'returned', job: null, ...(error === undefined ? {} : { error }) } satisfies MoveTunnel }).save();

            return true;
        };

        if (tunnel.state === 'leaving') {
            if (job?.state === 'succeeded') return returned();
            const tries = tunnel.tries ?? 0;
            if (tries >= TRIES || (await this.queue.unavailable(to)) !== null) {
                return returned(say('The Cloudflare Tunnel couldn’t be stopped on :to, so it may still answer for the domains there. Stop it from :to’s page.', { to: to.name }));
            }

            return this.leave(move, user, tries);
        }
        if (tunnel.state === 'returning' && job?.state === 'succeeded') return this.leave(move, user, 0);
        if (tunnel.state === 'returning' && job?.state === 'failed') {
            return returned(say('The Cloudflare Tunnel didn’t start on :from: :error', { from: from.name, error: String(job.error?.message ?? '') }));
        }

        // Not started on the source yet, or the start never got there.
        if (move.tunnel_token === null) return returned();
        if (offline !== null) return false;
        // Refused, it's tried again on the next pass.
        await refusable(
            async () => {
                const { id } = await this.send(from, user, CloudflareTunnel.KIND, { type: 'tunnel', action: 'up', token: move.tunnel_token }, null, 600);
                await move.forceFill({ tunnel: { state: 'returning', job: id } satisfies MoveTunnel }).save();
            },
            () => undefined,
        );

        return false;
    }

    /** Stops the tunnel on the destination, once it's back on the source. */
    private async leave(move: MachineMove, user: User, tries: number): Promise<false> {
        const to = await toOf(move);
        const id = await refusable<string | null>(
            async () => (await this.send(to, user, CloudflareTunnel.KIND, { type: 'tunnel', action: 'down' }, null, 600)).id,
            () => null,
        );
        await move.forceFill({ tunnel: { state: 'leaving', job: id, tries: tries + 1 } satisfies MoveTunnel }).save();

        return false;
    }

    /**
     * Deploys the app on the destination again without its domains. Its DNS
     * records go back to the source once that's finished, before the
     * destination's own record keeping would let go of them.
     */
    private async removeDomains(move: MachineMove, app: MachineMoveApp, user: User): Promise<void> {
        const to = await toOf(move);
        const spec = (await lastSpec(to, app.name)) ?? (await lastSpec(await fromOf(move), app.name));
        if (spec === null) return this.domainsRemoved(app, null);
        if ((await this.queue.unavailable(to)) !== null) {
            return this.domainsRemoved(app, say('Its domains are still on :to, which is offline. Remove them there.', { to: to.name }));
        }
        spec.domains = [];
        delete spec.snapshot_before;
        delete spec.snapshot_also;

        await refusable(
            async () => {
                const job = await this.queue.deploy(to, user, spec);
                this.queued.push(job);
                await app.forceFill({ state: 'removing_domains', deploy_job_id: job.id, error: null }).save();
            },
            (message) => this.domainsRemoved(app, message),
        );
    }

    /** The app is back to serving its domains from the source, with its Cloudflare records pointed there. */
    private async domainsRemoved(app: MachineMoveApp, error: string | null): Promise<void> {
        await app.forceFill({ state: 'rolled_back', error }).save();
        const move = await moveOf(app);
        const from = await fromOf(move);
        const domains = listed((await lastSpec(from, app.name))?.domains);
        await afterCommit(async () => {
            if (domains.length === 0 || !(await this.dns.connected(move.workspace_id))) return;
            try {
                await this.dns.point(from, app.name, domains, null, await move.related<User | null>('user'));
            } catch (e) {
                report(e);
            }
        });
    }

    /**
     * Removes what a cancelled move deployed on the destination, once each
     * deploy has ended and the destination has reported what it runs since.
     * An app is removed once every removal succeeded; a removal that fails
     * is tried again after the next scan, then left to the user.
     */
    private async cleanUp(stale: MachineMove): Promise<void> {
        await this.step(async () => {
            const move = await MachineMove.query().lockForUpdate().find(stale.id);
            if (move === null || move.whole() || move.state !== 'cancelled') return;
            const user = await MachineClones.actor(move);
            if (user === null) return;
            const to = await toOf(move);
            for (const app of await appsOf(move)) {
                if (app.state === 'removing') await this.removeApp(to, app, user);
            }

            const problems: string[] = [];
            await this.closePorts(move, user, problems);
            if (problems.length > 0) await move.forceFill({ error: problems.join(' ') }).save();
        });
    }

    /** One pass at removing one app of a cancelled move from the destination. */
    private async removeApp(to: Machine, app: MachineMoveApp, user: User): Promise<void> {
        const removed = async (): Promise<void> => {
            await app.forceFill({ state: 'removed', removals: null, error: null }).save();
        };
        const job = await findJob(app.deploy_job_id);
        if (going(job)) return;
        const ended = job === null ? [] : [job];

        const removals = app.removals;
        if (removals !== null) {
            const sent = await DaemonJob.query().whereKey(removals.jobs).get();
            if (sent.some(going)) return;
            if (removals.complete && sent.length === removals.jobs.length && sent.every((j) => j.state === 'succeeded')) return removed();
            const why = String(sent.find((j) => j.state !== 'succeeded')?.error?.message ?? app.error ?? say('The job didn’t finish.'));
            if (removals.tries >= TRIES) {
                const error = say(':app couldn’t be removed from :to: :error Remove it from :to’s page.', { app: app.name, to: to.name, error: why });
                await app.forceFill({ state: 'failed', error }).save();

                return;
            }
            await app.forceFill({ error: why }).save();
            // Tried again once the destination has said what's left.
            ended.push(...sent);
        }

        const since = await lastEnded(ended);
        if (since !== null && (to.inventory_scanned_at === null || to.inventory_scanned_at.lt(since))) {
            await this.queue.rescan(to, user);

            return;
        }
        const reason = await this.queue.unavailable(to);
        if (reason !== null) {
            await app.forceFill({ error: reason }).save();

            return;
        }

        const found = MachineMoves.keyed(Placement.containers(to, app.name)).filter((s) => detailsOf(s).managed === 'true');
        if (found.length === 0) return removed();
        // Releases that are gone already first, then what runs.
        const [retired, live]: FoundService[][] = [[], []];
        for (const service of found) ((await AppReleases.retired(to, service)) ? retired : live).push(service);
        const containers = [...retired, ...live];
        const ids: string[] = [];
        const complete = await refusable(
            async () => {
                for (const [i, service] of containers.entries()) {
                    // The data goes with the last of them: it's the copy this move made.
                    const spec = { type: 'service_remove', service: service.key, delete_data: i === containers.length - 1, delete_adopted_volumes: false };
                    ids.push((await this.send(to, user, 'service_remove', spec, service.key)).id);
                }

                return true;
            },
            async (message) => {
                await app.forceFill({ error: message }).save();

                return false;
            },
        );
        await app.forceFill({ removals: { jobs: ids, tries: (removals?.tries ?? 0) + 1, complete } }).save();
    }

    /**
     * A rollback: the copies the move deployed on the destination stop once
     * they've let go of the domains and the destination has said what runs
     * there since. They're kept, with anything written to them after the
     * switch-over, and scaling leaves them stopped. True once they have, or
     * couldn't be, which is reported.
     */
    private async stopCopies(move: MachineMove, user: User, problems: string[]): Promise<boolean> {
        const to = await toOf(move);
        let entries = move.destination_stopped;
        if (entries === null) {
            const apps = await appsOf(move);
            const running: string[] = [];
            for (const app of apps) {
                for (const service of await MachineMoves.containers(to, app.name)) {
                    if (service.status === 'running') running.push(service.key);
                }
            }
            const offline = (await this.queue.unavailable(to)) !== null;
            const last = await DaemonJob.query()
                .where('machine_id', to.id)
                .where('kind', 'deploy')
                .whereIn(
                    'service',
                    apps.map((app) => app.name),
                )
                .whereNotNull('finished_at')
                .orderByDesc('finished_at')
                .first();
            const since = await lastEnded(last === null ? [] : [last]);
            if (!offline && (to.inventory_scanned_at === null || (since !== null && to.inventory_scanned_at.lt(since)))) {
                await this.queue.rescan(to, user);

                return false;
            }
            entries = [];
            for (const key of running) {
                const job = offline
                    ? null
                    : await refusable<string | null>(
                          () => this.act(to, user, key, 'stop'),
                          () => null,
                      );
                entries.push({ key, job });
            }
            await move.forceFill({ destination_stopped: entries }).save();
        }

        const stops = await this.stops(entries);
        if (stops === 'waiting') return false;
        if (stops === 'failed') problems.push(say('Some of the apps this move deployed on :to couldn’t be stopped. Stop them from :to’s page.', { to: to.name }));

        return true;
    }

    /**
     * A cancel or a rollback: the ports the move opened on the destination
     * close again, one at a time, as they opened. A port that was already
     * open there is left open. One that won't close is reported and left.
     * True once none is left to close.
     */
    private async closePorts(move: MachineMove, user: User, problems: string[]): Promise<boolean> {
        const to = await toOf(move);
        const entries = [...(move.firewall ?? [])];
        let waiting = false;
        for (const [i, entry] of entries.entries()) {
            if (!['opening', 'closing'].includes(entry.state)) continue;
            const job = await findJob(entry.job);
            if (going(job)) {
                waiting = true;
                continue;
            }
            const why = (fallback: string): string => mbSubstr(String(job?.error?.message ?? say(fallback)), 0, 500);
            const ok = job?.state === 'succeeded';
            if (entry.state === 'opening') entries[i] = { ...entry, state: ok ? 'opened' : 'failed', error: ok ? null : why('The port couldn’t be opened.') };
            else if (ok) entries[i] = { ...entry, state: 'closed', error: null };
            else entries[i] = { ...entry, state: 'opened', left: true, error: why('The port couldn’t be closed.') };
        }

        if (!waiting) {
            for (const [i, entry] of entries.entries()) {
                const [port, proto] = splitRule(entry.rule);
                // SSH stays open whatever opened it: closing it could lock everyone out.
                if (entry.state !== 'opened' || entry.job === null || entry.left === true || port === 22) continue;
                const offline = await this.queue.unavailable(to);
                if (offline !== null) {
                    entries[i] = { ...entry, left: true, error: mbSubstr(offline, 0, 500) };
                    continue;
                }
                entries[i] = await refusable<MovePort>(
                    async () => {
                        const job = await this.send(to, user, 'firewall_rule', firewallJob('close', port, proto), null, 120);
                        waiting = true;
                        await Activity.record(move.workspace_id, 'machine.firewall', to.name, to, user, { action: 'close', port: entry.rule });

                        return { ...entry, state: 'closing', job: job.id };
                    },
                    (message) => ({ ...entry, left: true, error: mbSubstr(message, 0, 500) }),
                );
                break;
            }
        }
        await move.forceFill({ firewall: entries }).save();

        if (entries.some((e) => e.left === true)) {
            problems.push(say('Some ports this move opened on :to couldn’t be closed again. Close them in its firewall yourself.', { to: to.name }));
        }

        return !waiting;
    }

    /** The move's ports without those it never got to open. */
    private static unopened(entries: MovePort[] | null): MovePort[] | null {
        return entries === null ? null : entries.filter((e) => e.state !== 'waiting');
    }

    /** Whether the machine's firewall already lets the port in, by a rule of any kind. */
    private static allowedOn(machine: Machine, rule: string): boolean {
        const [port, proto] = splitRule(rule);
        for (const entry of listed(Firewall.report(machine)?.rules)) {
            if (!isRecord(entry) || (entry.verdict ?? 'allow') !== 'allow' || !(entry.proto == null || entry.proto === proto)) continue;
            for (const range of listed(entry.ports)) {
                if (isRecord(range) && port >= Number(range.start ?? 0) && port <= Number(range.end ?? range.start ?? 0)) return true;
            }
        }

        return false;
    }

    /**
     * Stops the source's apps answering pushes while they switch over, so a
     * push can't start them again there. What each was set to is kept, for
     * the destination at the switch-over or the source on a rollback.
     */
    private async holdPushes(move: MachineMove): Promise<MoveHandover> {
        const from = await fromOf(move);
        const settings = { ...from.app_settings };
        const apps: Record<string, boolean> = {};
        for (const { name } of await appsOf(move)) {
            apps[name] = Boolean(settings[name]?.deploy_on_push ?? false);
            if (apps[name]) settings[name] = { ...settings[name], deploy_on_push: false };
        }
        await from.forceFill({ app_settings: settings }).save();

        return { state: 'held', apps, hooks: [], docker_hub: [] };
    }

    /**
     * The apps now live on the destination: their settings, deploys on push
     * and deploy hooks go with them, so a push deploys where they run.
     */
    private async handOver(move: MachineMove): Promise<MoveHandover | null> {
        const handover = move.handover;
        if (handover === null || handover.state !== 'held') return handover;
        const [from, to] = [await fromOf(move), await toOf(move)];
        const source = from.app_settings ?? {};
        const target = { ...to.app_settings };
        for (const [app, push] of Object.entries(handover.apps)) {
            // Stopped on the source is about the source's release, not the destination's.
            const { stopped: _stopped, ...settings } = source[app] ?? {};
            target[app] = { ...target[app], ...settings, deploy_on_push: push };
        }
        await to.forceFill({ app_settings: target }).save();

        const apps = Object.keys(handover.apps);
        const hooks = [...handover.hooks];
        for (const row of await AppDeployHook.query().where('machine_id', from.id).whereIn('service', apps).get()) {
            if (await AppDeployHook.query().where('machine_id', to.id).where('service', row.service).exists()) continue;
            await row.forceFill({ machine_id: to.id }).save();
            hooks.push(row.id);
        }
        const dockerHub = [...handover.docker_hub];
        for (const row of await DockerHubApp.query().where('machine_id', from.id).whereIn('service', apps).get()) {
            if (await DockerHubApp.query().where('machine_id', to.id).where('service', row.service).exists()) continue;
            await row.forceFill({ machine_id: to.id }).save();
            dockerHub.push(row.id);
        }

        return { state: 'handed', apps: handover.apps, hooks, docker_hub: dockerHub };
    }

    /** A rollback: deploys on push and deploy hooks answer on the source again, as they did before the switch-over. */
    private async giveBackPushes(move: MachineMove): Promise<void> {
        const handover = move.handover;
        if (handover === null || handover.state === 'returned') return;
        const [from, to] = [await fromOf(move), await toOf(move)];
        const source = { ...from.app_settings };
        for (const [app, push] of Object.entries(handover.apps)) {
            if (push) source[app] = { ...source[app], deploy_on_push: true };
        }
        await from.forceFill({ app_settings: source }).save();

        if (handover.state === 'handed') {
            const target = { ...to.app_settings };
            for (const app of Object.keys(handover.apps)) {
                if (target[app] != null) target[app] = { ...target[app], deploy_on_push: false };
            }
            await to.forceFill({ app_settings: target }).save();
            await AppDeployHook.query().whereKey(handover.hooks).where('machine_id', to.id).update({ machine_id: from.id });
            await DockerHubApp.query().whereKey(handover.docker_hub).where('machine_id', to.id).update({ machine_id: from.id });
        }
        await move.forceFill({ handover: { ...handover, state: 'returned' } }).save();
    }

    /**
     * What runs on the destination for the moved apps, other than the
     * databases the move restores into: what could be using those databases
     * while they're restored (their inventory keys). Nothing when the move
     * copies no database.
     */
    private static async writersOn(to: Machine, move: MachineMove): Promise<string[]> {
        const databases: string[] = [];
        for (const copy of await MachineMoves.allCopies(move)) {
            const key = MachineMoveCopy.dumps(copy.method) ? await MachineMoves.keyOf(to, copy.container) : null;
            if (key !== null) databases.push(key);
        }
        if (databases.length === 0) return [];
        const keys: string[] = [];
        for (const app of await appsOf(move)) {
            for (const service of await MachineMoves.containers(to, app.name)) {
                if (service.status === 'running' && !databases.includes(service.key)) keys.push(service.key);
            }
        }

        return keys;
    }

    /** A move that failed stopping the source's or the destination's apps: stops that didn't go through are sent again. */
    private async stopAgain<T extends MoveQuieted>(machine: Machine, entries: T[], user: User): Promise<T[]> {
        const again: T[] = [];
        for (const entry of entries) {
            const job = await findJob(entry.job);
            again.push(job?.state === 'succeeded' || going(job) ? entry : { ...entry, job: await this.act(machine, user, entry.key, 'stop') });
        }

        return again;
    }

    private async deploy(move: MachineMove, app: MachineMoveApp, user: User, withDomains: boolean): Promise<void> {
        const [from, to] = [await fromOf(move), await toOf(move)];
        const spec = await lastSpec(from, app.name);
        if (spec === null) {
            await app.forceFill({ state: 'failed', error: say('ServerOS no longer has a deploy of it on :from.', { from: from.name }) }).save();

            return;
        }
        if (!withDomains) spec.domains = [];
        delete spec.snapshot_before;
        delete spec.snapshot_also;
        // The version the source runs, which a rollback there may have made
        // older than its last deploy: the copied data is that version's.
        if (AppDeploys.isImage(spec)) {
            const live = await MachineFile.liveImage(from, app.name, spec);
            for (const key of ['commit', 'build', 'files', 'dockerfile']) {
                if (live[key] === undefined) delete spec[key];
                else spec[key] = live[key];
            }
        } else {
            spec.commit = await AppDeploys.liveCommit(from, app.name, spec);
        }
        // The destination fetches uploaded code from the panel, which serves
        // an upload only before its expiry: keep it, as prune would.
        const upload = await DeploySource.fromRepoUrl(typeof spec.repo === 'string' ? spec.repo : null);
        if (upload?.onHand()) await upload.forceFill({ expires_at: now().addHours(DeploySource.KEEP_HOURS) }).save();

        await refusable(
            async () => {
                const job = await this.queue.deploy(to, user, spec);
                this.queued.push(job);
                await app.forceFill({ state: withDomains ? 'deploying_domains' : 'deploying', deploy_job_id: job.id, error: null }).save();
            },
            async (message) => {
                await app.forceFill({ state: 'failed', error: message }).save();
            },
        );
    }

    private async setUpReceiver(move: MachineMove, user: User): Promise<void> {
        const pair = await this.keys.generate();
        await move.forceFill({ private_key: pair.private, public_key: pair.public, host_key: null, receiver_state: 'setting_up', receiver_tries: 0 }).save();

        await refusable(
            async () => {
                const spec = { type: 'backup_receiver', public_keys: [...(await MachineMoves.otherKeys(move)), pair.public] };
                const job = await this.send(await toOf(move), user, 'backup_receiver', spec, null, 120);
                await move.forceFill({ receiver_job_id: job.id }).save();
            },
            async (message) => {
                await move.forceFill({ receiver_state: 'failed', error: message }).save();
            },
        );
    }

    /**
     * Takes the move's key off the destination's receiver, keeping every
     * other key it has. It's revoked once the destination confirms; until
     * then moves:tick sends it again whenever the last try didn't get there.
     * A try the destination turned down is sent again at once, then after 2,
     * 4, 8 minutes and so on, up to a day apart, and after a few the move
     * says so, as a key left allowed in is worth knowing about.
     */
    private async revoke(move: MachineMove, user: User): Promise<void> {
        if (move.receiver_state === null || !['setting_up', 'ready', 'failed', 'revoking'].includes(move.receiver_state)) return;
        if (move.receiver_state === 'revoking' && move.receiver_job_id !== null) {
            const job = await findJob(move.receiver_job_id);
            if (job?.state === 'succeeded') return this.revoked(move);
            if (going(job)) return;
            const tries = move.receiver_tries;
            const wait = tries <= 1 ? 0 : Math.min(REVOKE_WAIT_MAX, 2 ** (tries - 1));
            const last = job?.finished_at ?? job?.updated_at ?? null;
            if (last !== null && last.gt(now().subMinutes(wait))) return;
            if (tries >= TRIES && move.error === null) await move.forceFill({ error: await MachineMoves.keyLeft(move) }).save();
        }
        const to = await toOf(move);
        const waits = async (): Promise<void> => {
            await move.forceFill({ receiver_state: 'revoking', receiver_job_id: null }).save();
        };
        // Not now: a job to an offline machine would only be refused.
        if ((await this.queue.unavailable(to)) !== null) return waits();
        await refusable(async () => {
            const job = await this.send(to, user, 'backup_receiver', { type: 'backup_receiver', public_keys: await MachineMoves.otherKeys(move) }, null, 120);
            await move.forceFill({ receiver_state: 'revoking', receiver_job_id: job.id, receiver_tries: move.receiver_tries + 1 }).save();
        }, waits);
    }

    /** The destination said the move's key is gone. */
    private async revoked(move: MachineMove): Promise<void> {
        const error = move.error === (await MachineMoves.keyLeft(move)) ? null : move.error;
        await move.forceFill({ receiver_state: 'revoked', error }).save();
    }

    /** What the move says while the destination keeps turning down taking its key off. */
    private static async keyLeft(move: MachineMove): Promise<string> {
        return say(
            ':to hasn’t taken this move’s key off its backup receiver yet. ServerOS keeps trying, less often each time. Check :to’s daemon is running and up to date.',
            { to: (await toOf(move)).name },
        );
    }

    /** Keys the destination's receiver keeps for its backups and other moves. */
    private static async otherKeys(move: MachineMove): Promise<string[]> {
        return BackupReceivers.keysFor(await toOf(move), move);
    }

    private static destination(move: MachineMove, to: Machine): Bag {
        return { type: 'sftp', host: to.ip_address, port: 22, user: 'serveros-backups', private_key: move.private_key, host_key: move.host_key };
    }

    /** Where the source sent a snapshot, inside the destination's receiver folder. */
    private static receivedPath(job: DaemonJob): string | null {
        const { location, snapshot } = job.result ?? {};
        if (typeof location !== 'string' || typeof snapshot !== 'string') return null;
        const found = /^sftp:\/\/[^/?#]*\/*([^?#]*)/.exec(location);
        if (found === null) return null;
        const path = found[1];

        return /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(path) && path.endsWith(`/${snapshot}`) && path.length <= 500 ? path : null;
    }

    private static keyed(services: Bag[]): FoundService[] {
        return services.filter((s): s is FoundService => typeof s.key === 'string');
    }

    /** The app's live containers. */
    private static async containers(machine: Machine, app: string): Promise<FoundService[]> {
        const live: FoundService[] = [];
        for (const service of MachineMoves.keyed(Placement.containers(machine, app))) {
            if (!(await AppReleases.retired(machine, service))) live.push(service);
        }

        return live;
    }

    /** The copies a scaled app runs beside its live release (`-c2` and up): they write to the same data. */
    private static async scaledCopies(machine: Machine, app: string): Promise<FoundService[]> {
        const copies: FoundService[] = [];
        for (const service of servicesOn(machine)) {
            if (!AppReleases.isCopy(service) || AppReleases.parse(MachineMoves.containerName(service))?.app !== app) continue;
            if (!(await AppReleases.retired(machine, service))) copies.push(service);
        }

        return copies;
    }

    private static async dataOf(machine: Machine, app: string): Promise<{ service: string; container: string; method: string }[]> {
        const data = [];
        for (const service of await MachineMoves.containers(machine, app)) {
            const method = detailsOf(service).backup;
            if (typeof method === 'string' && (MachineMoveCopy.METHODS as readonly string[]).includes(method)) {
                data.push({ service: service.key, container: MachineMoves.containerName(service), method });
            }
        }

        return data;
    }

    private static containerName(service: Bag): string {
        return String(service.name ?? '').replace(/^\/+/, '');
    }

    private static async keyOf(machine: Machine, container: string): Promise<string | null> {
        for (const service of servicesOn(machine)) {
            if (MachineMoves.containerName(service) === container && !(await AppReleases.retired(machine, service))) return service.key;
        }

        return null;
    }

    /**
     * The source's apps, or the destination's, stopping for the final copy.
     * A stop the machine never answered counts as failed once it's stale, so
     * a machine that drops mid-switch doesn't hold the move forever.
     */
    private async stops(entries: MoveQuieted[] | null): Promise<'done' | 'waiting' | 'failed'> {
        let waiting = false;
        for (const entry of entries ?? []) {
            const job = await findJob(entry.job);
            if (job === null) return 'failed';
            if (going(job)) waiting = true;
            else if (job.state !== 'succeeded') return 'failed';
        }

        return waiting ? 'waiting' : 'done';
    }

    /** Job ids the move waits on, with their timeouts. */
    private async inFlight(move: MachineMove): Promise<[string, number][]> {
        const ids: [string, number][] = [];
        if (move.receiver_state === 'setting_up' && move.receiver_job_id !== null) ids.push([move.receiver_job_id, 120]);
        for (const app of await appsOf(move)) {
            if (['deploying', 'deploying_domains', 'removing_domains'].includes(app.state) && app.deploy_job_id !== null) {
                ids.push([app.deploy_job_id, DaemonJobQueue.DEPLOY_TIMEOUT_SECS]);
            }
            for (const copy of await copiesOf(app)) {
                if (copy.state === 'sending' && copy.backup_job_id !== null) ids.push([copy.backup_job_id, DATA_TIMEOUT]);
                if (copy.state === 'restoring' && copy.restore_job_id !== null) ids.push([copy.restore_job_id, DATA_TIMEOUT]);
            }
        }

        return ids;
    }

    private async jobGone(id: string, error: string): Promise<void> {
        await MachineMove.query().where('receiver_job_id', id).where('receiver_state', 'setting_up').update({ receiver_state: 'failed', error });
        await MachineMoveApp.query().where('deploy_job_id', id).whereIn('state', ['deploying', 'deploying_domains']).update({ state: 'failed', error });
        for (const app of await MachineMoveApp.query().where('deploy_job_id', id).where('state', 'removing_domains').get()) await this.domainsRemoved(app, error);
        await MachineMoveCopy.query().where('backup_job_id', id).where('state', 'sending').update({ state: 'failed', error });
        await MachineMoveCopy.query().where('restore_job_id', id).where('state', 'restoring').update({ state: 'failed', error });
    }
}
