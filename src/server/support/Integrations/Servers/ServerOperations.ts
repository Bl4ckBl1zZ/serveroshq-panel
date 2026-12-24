/**
 * App\Support\Integrations\Servers\ServerOperations (app/Support/Integrations/Servers/ServerOperations.php):
 * making and resizing servers, changes that take several provider calls and some waiting.
 * Each runs as an IntegrationOperation, moved on a step at a time by
 * AdvanceIntegrationOperation, so nothing blocks a page.
 *
 * Providers that make a server in two goes (PreparesServers) start in the "create" step;
 * ones that can't take cloud-init (RunsCommands) get the install script run inside the
 * server once it can, or show the person the one-line command. Both are kept encrypted
 * (Crypt::encryptString) in the operation's input.
 *
 *   const op = await ServerOperations.make().create(integration, user, spec);
 *   await ServerOperations.props(op);
 */
import { CreateJoinCommand } from '@/server/actions/Machines/CreateJoinCommand';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { decryptString, encryptString } from '@/server/laravel/encrypter';
import { __, type Replace } from '@/server/laravel/translator';
import { Log, report } from '@/server/log';
import type { Integration } from '@/server/models/Integration';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import type { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import type { Machine } from '@/server/models/Machine';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import type { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Edition } from '@/server/support/Edition';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr } from '../php';
import { ActionState } from './ActionState';
import { CloudInit } from './CloudInit';
import { CloudServers } from './CloudServers';
import type { ManagesServers } from './ManagesServers';
import { NewServer } from './NewServer';
import type { PreparesServers } from './PreparesServers';
import { type RunsCommands, RunsCommandsState } from './RunsCommands';
import { Server } from './Server';
import { ServerSize } from './ServerSize';
import type { ServerType } from './ServerType';
import type { SizesFreely } from './SizesFreely';

const WAIT = 5;
const INSTALL_WAIT = 20;
const SLOW_WAIT = 10;
const MAX_CHECKS = 600;
const LOST_MINUTES = 45;
const INSTALL_MINUTES = 30;
const SHUTDOWN_GRACE = 60;
const SHUTDOWN_LIMIT = 300;
const ACTION_MINUTES = 30;
const AGENT_MINUTES = 10;

type Plan = [string, string[]][];

const STEPS: Record<string, Plan> = {
    create: [
        ['create', ['create']],
        ['boot', ['boot']],
        ['install', ['install']],
    ],
    resize: [
        ['stop', ['stop', 'stopping']],
        ['change', ['change', 'changing']],
        ['start', ['start', 'starting']],
    ],
    power_cycle: [
        ['stop', ['stop', 'stopping']],
        ['start', ['start', 'starting']],
    ],
};

/** A resize the provider does with the server running: one step from start to end. */
const IN_PLACE: Plan = [['change', ['stop', 'change', 'changing', 'start', 'starting']]];

const implementsContract = (manager: ManagesServers, contract: 'PreparesServers' | 'RunsCommands' | 'SizesFreely'): boolean =>
    typeof (manager as { implements?: (c: string) => boolean }).implements === 'function' && (manager as unknown as { implements(c: string): boolean }).implements(contract);

const t = (text: string, replace: Replace = {}): string => __(text, replace);

async function dispatchAdvance(id: number, delay: number | null = null): Promise<void> {
    const { AdvanceIntegrationOperation } = await import('@/server/jobs/AdvanceIntegrationOperation');
    const pending = AdvanceIntegrationOperation.dispatch(id);
    if (delay !== null) pending.delay(now().addSeconds(delay));
    await pending;
}

/** MachineLimitReached::selfHostedMessage(). */
function selfHostedMessage(workspace: Workspace): string | null {
    if (!Edition.selfHosted()) return null;

    return __('This install allows :count machines per workspace. Remove one, or ask whoever runs this install to raise SERVEROS_SELF_HOSTED_MACHINES.', { count: Math.trunc(Number(workspace.machineLimit()) || 0) });
}

export class ServerOperations {
    static readonly KEY = 'App\\Support\\Integrations\\Servers\\ServerOperations';

    static readonly CREATE = 'create';
    static readonly RESIZE = 'resize';
    static readonly POWER_CYCLE = 'power_cycle';

    constructor(private readonly join: CreateJoinCommand = CreateJoinCommand.make()) {}

    static make(): ServerOperations {
        return app.make<ServerOperations>(ServerOperations.KEY, () => new ServerOperations());
    }

    /**
     * Makes the server now, so a refusal shows in the form, and follows its start and
     * install in the background. `setup` is a SetupProfile's script, which holds secrets:
     * only ever kept encrypted.
     *
     * @throws IntegrationFailed
     */
    async create(
        integration: Integration,
        user: User,
        spec: NewServer,
        { setup = null, policy = null, tags = [] }: { setup?: string | null; policy?: MachinePolicy | null; tags?: Tag[] } = {},
    ): Promise<IntegrationOperation> {
        const manager = CloudServers.manager(integration);
        if (manager === null) throw new IntegrationFailed(t('This account can’t make servers.'));
        const workspace = await integration.related<Workspace>('workspace');

        let joined;
        try {
            joined = await this.join.create(workspace, user, { minutes: 60, policy, tags });
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            throw new IntegrationFailed(e.message, IntegrationFailed.UNAVAILABLE);
        }
        if (joined === null) {
            throw new IntegrationFailed(selfHostedMessage(workspace) ?? t('Your plan’s machines are all in use. Make room or upgrade, then make the server.'));
        }

        let started;
        try {
            started = await manager.create(integration, spec, CloudInit.userData(CloudInit.hostname(spec.name), joined.command, setup));
        } catch (e) {
            if (e instanceof IntegrationFailed) await joined.enrolment.update({ expires_at: now() });
            throw e;
        }

        let operation: IntegrationOperation;
        try {
            await integration.servers().updateOrCreate(
                { server_id: started.server.id },
                {
                    name: started.server.name,
                    details: started.server.toArray(),
                    daemon_enrolment_id: joined.enrolment.id,
                    synced_at: now(),
                },
            );
            await integration.forceFill({ meta: { ...(integration.meta ?? {}), servers: Math.trunc(Number((integration.meta ?? {}).servers ?? 0) || 0) + 1 } }).save();

            const input: Record<string, unknown> = { ...{ name: spec.name, location: spec.location, type: spec.type, image: spec.image }, ...spec.toArray() };
            if (spec.size !== null) {
                input.type_label = spec.size.label();
            }
            if (implementsContract(manager, 'RunsCommands')) {
                input.install = encryptString(CloudInit.script(joined.command, setup));
                input.command = encryptString(CloudInit.oneLine(joined.command));
            }
            operation = await integration.operations().create({
                kind: ServerOperations.CREATE,
                user_id: user.id,
                server_id: started.server.id,
                state: 'running',
                step: implementsContract(manager, 'PreparesServers') ? 'create' : 'boot',
                action_id: started.actionId,
                step_started_at: now(),
                input,
            });
        } catch (e) {
            // The server exists at the provider but nothing here follows it: say which one, and close its join command.
            Log.error('Server made but not tracked', { integration: integration.id, server: started.server.id, error: e instanceof Error ? e.message : String(e) });
            try {
                await joined.enrolment.update({ expires_at: now() });
            } catch (expire) {
                report(expire);
            }
            throw e;
        }
        await dispatchAdvance(operation.id, WAIT);

        return operation;
    }

    async resize(row: IntegrationServer, machine: Machine, user: User, type: ServerType, growDisk: boolean): Promise<IntegrationOperation> {
        const integration = await row.related<Integration>('integration');
        const powerOff = CloudServers.manager(integration)?.rules().resizeNeedsPowerOff ?? true;
        const details = (row.details ?? {}) as Record<string, unknown>;
        const operation = await integration.operations().create({
            kind: ServerOperations.RESIZE,
            machine_id: machine.id,
            user_id: user.id,
            server_id: row.server_id,
            state: 'queued',
            step: 'stop',
            step_started_at: now(),
            input: { type: type.name, type_label: type.label, from: details.typeLabel ?? details.type ?? null, grow_disk: growDisk, power_off: powerOff },
        });
        await dispatchAdvance(operation.id);

        return operation;
    }

    /** Turns the server off and, once it's off, on again, for providers whose power cycle can't be one call (ServerRules powerCycleSteps). */
    async powerCycle(row: IntegrationServer, machine: Machine, user: User): Promise<IntegrationOperation> {
        const integration = await row.related<Integration>('integration');
        const operation = await integration.operations().create({
            kind: ServerOperations.POWER_CYCLE,
            machine_id: machine.id,
            user_id: user.id,
            server_id: row.server_id,
            state: 'queued',
            step: 'stop',
            step_started_at: now(),
            input: { name: machine.name },
        });
        await dispatchAdvance(operation.id);

        return operation;
    }

    /** A resize to a size picked by hand (SizesFreely), done with the server running. */
    async resizeTo(row: IntegrationServer, machine: Machine, user: User, size: ServerSize, restart: boolean): Promise<IntegrationOperation> {
        const integration = await row.related<Integration>('integration');
        const operation = await integration.operations().create({
            kind: ServerOperations.RESIZE,
            machine_id: machine.id,
            user_id: user.id,
            server_id: row.server_id,
            state: 'queued',
            step: 'change',
            step_started_at: now(),
            input: { size: size.toArray(), restart, type_label: size.label(), from: ServerSize.of(Server.fromArray((row.details ?? {}) as Record<string, unknown>)).label(), power_off: false },
        });
        await dispatchAdvance(operation.id);

        return operation;
    }

    static async busy(machine: Machine): Promise<boolean> {
        await ServerOperations.expireLost();

        return IntegrationOperation.query().where('machine_id', machine.id).whereIn('state', IntegrationOperation.ACTIVE).exists();
    }

    /** A change nothing moved on for a long while lost its job: it stops counting as in progress. */
    static async expireLost(): Promise<void> {
        await IntegrationOperation.query()
            .whereIn('state', IntegrationOperation.ACTIVE)
            .where('updated_at', '<', now().subMinutes(LOST_MINUTES))
            .update({
                state: 'failed',
                error: t('ServerOS lost track of this change. Check the server in the provider’s console.'),
                finished_at: now(),
                updated_at: now(),
            });
    }

    /** Seconds until the next step, or null when nothing more is to do. */
    async advance(operation: IntegrationOperation): Promise<number | null> {
        if (!operation.active()) return null;
        const integration = await operation.related<Integration>('integration');
        const manager = CloudServers.manager(integration);
        if (manager === null || operation.server_id === null) {
            await this.fail(operation, t('The account this belonged to was disconnected.'));
            return null;
        }

        operation.checks++;
        operation.state = 'running';
        if (operation.checks > MAX_CHECKS) {
            await this.failWith(operation, integration, manager, t('It took too long. Check the server in the provider’s console.'));
            return null;
        }

        let wait: number | null;
        try {
            wait =
                operation.kind === ServerOperations.RESIZE || operation.kind === ServerOperations.POWER_CYCLE
                    ? await this.advanceResize(operation, integration, manager)
                    : await this.advanceCreate(operation, integration, manager);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            if ((e.reason === IntegrationFailed.UNAVAILABLE || e.reason === IntegrationFailed.RATE_LIMITED) && operation.checks < MAX_CHECKS) {
                await operation.save();
                return 30;
            }
            await this.failWith(operation, integration, manager, e.message);
            return null;
        }

        if (operation.active()) {
            await operation.save();
        }

        return operation.active() ? wait : null;
    }

    async giveUp(operation: IntegrationOperation): Promise<void> {
        const integration = await operation.related<Integration>('integration');
        const manager = CloudServers.manager(integration);
        const message = t('Something went wrong on ServerOS’s side. Check the server in the provider’s console.');
        if (manager === null) await this.fail(operation, message);
        else await this.failWith(operation, integration, manager, message);
    }

    private async advanceCreate(op: IntegrationOperation, integration: Integration, manager: ManagesServers): Promise<number | null> {
        const id = String(op.server_id ?? '');

        if (op.step === 'create') {
            if (op.action_id !== null) {
                const state = await manager.action(integration, op.action_id);
                if (state.state === ActionState.RUNNING) {
                    this.stillWithin(op, ACTION_MINUTES);
                    return WAIT;
                }
                if (state.state === ActionState.FAILED) {
                    throw new IntegrationFailed(t('The provider couldn’t make the server: :reason', { reason: ServerOperations.sentence(String(state.error ?? '')) }));
                }
            }
            const actionId = implementsContract(manager, 'PreparesServers') ? await (manager as ManagesServers & PreparesServers).prepare(integration, id, NewServer.fromArray(op.input ?? {})) : null;
            this.step(op, 'boot');
            op.action_id = actionId;

            return WAIT;
        }

        if (op.step === 'boot') {
            let server: Server | null;
            if (op.action_id !== null) {
                const state = await manager.action(integration, op.action_id);
                if (state.state === ActionState.RUNNING) {
                    this.stillWithin(op, ACTION_MINUTES);
                    return WAIT;
                }
                if (state.state === ActionState.FAILED) {
                    throw new IntegrationFailed(t('The provider couldn’t start the server: :reason', { reason: ServerOperations.sentence(String(state.error ?? '')) }));
                }
                server = await manager.server(integration, id);
            } else {
                server = await manager.server(integration, id);
                if (server === null) throw new IntegrationFailed(t('The server was deleted before it joined.'));
                if (server.status !== 'running') {
                    this.stillWithin(op, ACTION_MINUTES);
                    return WAIT;
                }
            }
            if (server !== null) {
                await integration
                    .servers()
                    .where('server_id', id)
                    .update({ details: JSON.stringify(server.toArray()), name: server.name, synced_at: now() });
            }
            this.step(op, 'install');

            return INSTALL_WAIT;
        }

        const row = await integration.servers().where('server_id', id).first();
        if (row === null) {
            throw new IntegrationFailed(t('The server was deleted before it joined.'));
        }
        const enrolment = await row.related<DaemonEnrolment | null>('enrolment');
        const machineId = row.machine_id ?? enrolment?.machine_id ?? null;
        if (machineId !== null) {
            if (row.machine_id === null && !(await IntegrationServer.query().where('machine_id', machineId).exists())) {
                await row.forceFill({ machine_id: machineId }).save();
            }
            await ServerOperations.finish(op, { machine_id: machineId });

            return null;
        }
        if (implementsContract(manager, 'RunsCommands')) {
            await this.runInstall(op, integration, manager as ManagesServers & RunsCommands, id);
        }
        if (op.step_started_at?.lt(now().subMinutes(INSTALL_MINUTES))) {
            throw new IntegrationFailed(
                t('The server is up, but ServerOS didn’t hear from it within :minutes minutes. Open its console at the provider and look at /var/log/cloud-init-output.log.', { minutes: INSTALL_MINUTES }),
            );
        }

        return INSTALL_WAIT;
    }

    /** Runs the install inside the server once its agent answers; without one, the person is shown the command. */
    private async runInstall(op: IntegrationOperation, integration: Integration, manager: RunsCommands, id: string): Promise<void> {
        const result = op.result ?? {};
        const runner = result.runner ?? null;
        if (runner === 'manual' || runner === 'ran') return;
        if (runner === 'running') {
            let ran;
            try {
                ran = await manager.ran(integration, id, String(result.handle ?? ''));
            } catch (e) {
                if (e instanceof IntegrationFailed) return;
                throw e;
            }
            if (ran === null) return;
            if (!ran.ok()) {
                throw new IntegrationFailed(t('The install stopped with an error: :output', { output: ServerOperations.tail(ran.output) }));
            }
            op.result = { ...(op.result ?? {}), runner: 'ran' };

            return;
        }

        const state = await manager.runner(integration, id);
        const script = ServerOperations.secret((op.input ?? {}).install ?? null);
        if (state === RunsCommandsState.READY && script !== null) {
            op.result = { ...(op.result ?? {}), runner: 'running', handle: await manager.run(integration, id, script) };

            return;
        }
        if (state !== RunsCommandsState.WAITING || script === null || op.step_started_at?.lt(now().subMinutes(AGENT_MINUTES))) {
            op.result = { ...(op.result ?? {}), runner: 'manual', why: state === RunsCommandsState.WAITING ? 'silent' : 'none' };
            op.step_started_at = now();

            return;
        }
        op.result = { ...(op.result ?? {}), runner: 'waiting' };
    }

    private async advanceResize(op: IntegrationOperation, integration: Integration, manager: ManagesServers): Promise<number | null> {
        const id = String(op.server_id ?? '');
        const input = (): Record<string, unknown> => op.input ?? {};
        const result = (): Record<string, unknown> => op.result ?? {};

        for (let i = 0; i < 8; i++) {
            switch (op.step) {
                case 'stop': {
                    const server = await manager.server(integration, id);
                    if (server === null) throw new IntegrationFailed(t('The server isn’t in the account any more.'), IntegrationFailed.NOT_FOUND);
                    const cycle = op.kind === ServerOperations.POWER_CYCLE;
                    const running = server.status !== 'off';
                    const stop = running && (cycle || manager.rules().resizeNeedsPowerOff);
                    op.result = { ...result(), was_running: running, stopped: stop || cycle, forced: cycle };
                    if (!stop) {
                        this.step(op, cycle ? 'start' : 'change');
                        break;
                    }
                    if (cycle) await manager.powerOff(integration, id);
                    else await manager.shutdown(integration, id);
                    this.step(op, 'stopping');

                    return WAIT;
                }

                case 'stopping': {
                    if ((await manager.server(integration, id))?.status === 'off') {
                        this.step(op, op.kind === ServerOperations.POWER_CYCLE ? 'start' : 'change');
                        break;
                    }
                    const since = Math.trunc(op.step_started_at?.diffInSeconds(now()) ?? 0);
                    if (since > SHUTDOWN_LIMIT) {
                        throw new IntegrationFailed(op.kind === ServerOperations.POWER_CYCLE ? t('It didn’t turn off. Check it in the provider’s console.') : t('It didn’t turn off, so its type wasn’t changed.'));
                    }
                    if (since >= SHUTDOWN_GRACE && !(result().forced ?? false)) {
                        await manager.powerOff(integration, id);
                        op.result = { ...result(), forced: true };
                    }

                    return WAIT;
                }

                case 'change': {
                    const size = input().size;
                    if (size !== null && typeof size === 'object') {
                        if (!implementsContract(manager, 'SizesFreely')) {
                            throw new IntegrationFailed(t('Something went wrong on ServerOS’s side. Check the server in the provider’s console.'));
                        }
                        const change = await (manager as ManagesServers & SizesFreely).resizeTo(integration, id, ServerSize.fromArray(size as Record<string, unknown>), Boolean(input().restart ?? true));
                        op.result = { ...result(), waits_for_restart: !change.applied };
                        if (change.actionId === null) {
                            await this.finishResize(op, integration, manager);
                            return null;
                        }
                        this.step(op, 'changing');
                        op.action_id = change.actionId;

                        return WAIT;
                    }
                    const actionId = await manager.resize(integration, id, String(input().type ?? ''), Boolean(input().grow_disk ?? false));
                    this.step(op, 'changing');
                    op.action_id = actionId;

                    return WAIT;
                }

                case 'changing': {
                    if (op.action_id === null) {
                        const server = await manager.server(integration, id);
                        if (server === null) throw new IntegrationFailed(t('The server isn’t in the account any more.'), IntegrationFailed.NOT_FOUND);
                        const settled = (result().was_running ?? false) && !(result().stopped ?? false) ? ['running'] : ['running', 'off'];
                        if (server.type !== String(input().type ?? '') || !settled.includes(server.status)) {
                            this.stillWithin(op, ACTION_MINUTES);
                            return SLOW_WAIT;
                        }
                        this.step(op, 'start');
                        break;
                    }
                    const state = await manager.action(integration, String(op.action_id));
                    if (state.state === ActionState.RUNNING) {
                        this.stillWithin(op, ACTION_MINUTES);
                        return SLOW_WAIT;
                    }
                    if (state.state === ActionState.FAILED) {
                        const size = input().size;
                        throw new IntegrationFailed(
                            size !== null && typeof size === 'object'
                                ? t('The new size is saved, but it didn’t restart: :reason It applies the next time it restarts.', { reason: ServerOperations.sentence(String(state.error ?? '')) })
                                : t('The type wasn’t changed: :reason', { reason: ServerOperations.sentence(String(state.error ?? '')) }),
                        );
                    }
                    this.step(op, 'start');
                    break;
                }

                case 'start': {
                    if (!(result().stopped ?? false)) {
                        await this.finishResize(op, integration, manager);
                        return null;
                    }
                    const actionId = await manager.powerOn(integration, id);
                    this.step(op, 'starting');
                    op.action_id = actionId;

                    return WAIT;
                }

                case 'starting': {
                    if (op.action_id === null) {
                        if ((await manager.server(integration, id))?.status !== 'running') {
                            this.stillWithin(op, ACTION_MINUTES);
                            return WAIT;
                        }
                        await this.finishResize(op, integration, manager);
                        return null;
                    }
                    const state = await manager.action(integration, String(op.action_id));
                    if (state.state === ActionState.RUNNING) {
                        this.stillWithin(op, ACTION_MINUTES);
                        return WAIT;
                    }
                    if (state.state === ActionState.FAILED) {
                        throw new IntegrationFailed(
                            op.kind === ServerOperations.POWER_CYCLE
                                ? t('It turned off but didn’t start again: :reason Start it from the provider’s console.', { reason: ServerOperations.sentence(String(state.error ?? '')) })
                                : t('It was resized but didn’t start again: :reason Start it from the provider’s console.', { reason: ServerOperations.sentence(String(state.error ?? '')) }),
                        );
                    }
                    await this.finishResize(op, integration, manager);

                    return null;
                }

                default:
                    throw new IntegrationFailed(t('Something went wrong on ServerOS’s side. Check the server in the provider’s console.'));
            }
        }

        return WAIT;
    }

    private async finishResize(op: IntegrationOperation, integration: Integration, manager: ManagesServers): Promise<void> {
        try {
            const server = await manager.server(integration, String(op.server_id ?? ''));
            if (server !== null) {
                await integration
                    .servers()
                    .where('server_id', op.server_id)
                    .update({ details: JSON.stringify(server.toArray()), synced_at: now() });
            }
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
        }
        await ServerOperations.finish(op);
    }

    /** A resize that stopped the server starts it again before giving up, so a failure never leaves it off. */
    private async failWith(op: IntegrationOperation, integration: Integration, manager: ManagesServers, message: string): Promise<void> {
        if (
            (op.kind === ServerOperations.RESIZE || op.kind === ServerOperations.POWER_CYCLE) &&
            ((op.result ?? {}).stopped ?? false) &&
            ['stopping', 'change', 'changing'].includes(op.step ?? '')
        ) {
            try {
                await manager.powerOn(integration, String(op.server_id ?? ''));
                message += ' ' + t('ServerOS turned it back on.');
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                message += ' ' + t('ServerOS couldn’t start it again, so start it from the provider’s console.');
            }
        }
        if (op.kind === ServerOperations.CREATE) {
            const row = await integration.servers().where('server_id', op.server_id).first();
            const enrolment = row !== null ? await row.related<DaemonEnrolment | null>('enrolment') : null;
            await enrolment?.update({ expires_at: now() });
        }
        await this.fail(op, message);
    }

    private async fail(op: IntegrationOperation, message: string): Promise<void> {
        await op.forceFill({ state: 'failed', error: message, finished_at: now() }).save();
    }

    static async finish(op: IntegrationOperation, result: Record<string, unknown> = {}): Promise<void> {
        await op
            .forceFill({
                state: 'done',
                step: 'done',
                action_id: null,
                result: { ...(op.result ?? {}), ...result },
                machine_id: result.machine_id ?? op.machine_id,
                finished_at: now(),
            })
            .save();
    }

    private step(op: IntegrationOperation, step: string): void {
        op.forceFill({ step, step_started_at: now(), action_id: null });
    }

    private stillWithin(op: IntegrationOperation, minutes: number): void {
        if (op.step_started_at?.lt(now().subMinutes(minutes))) {
            throw new IntegrationFailed(t('The provider is taking too long. Check the server in its console.'));
        }
    }

    static async props(op: IntegrationOperation): Promise<Record<string, unknown>> {
        const input = op.input ?? {};
        const result = op.result ?? {};
        const sized = input.size !== null && typeof input.size === 'object';
        const labels: Record<string, string> = {
            create: t('Make the server'),
            boot: t('Start it'),
            install: t('Install ServerOS and join'),
            stop: t('Shut it down'),
            change: sized ? t('Change the size') : t('Change the type'),
            start: t('Start it again'),
        };
        const steps: string[] = [];
        let current: number | null = null;
        const plan = op.kind === ServerOperations.RESIZE && (input.power_off ?? true) === false ? IN_PLACE : (STEPS[op.kind] ?? []);
        plan.forEach(([key, internal], index) => {
            steps.push(key);
            if (internal.includes(op.step as string)) current = index;
        });
        const at: number = op.state === 'done' ? steps.length : (current ?? 0);
        const machine = op.machine_id !== null ? await op.related<Machine | null>('machine') : null;

        return {
            id: op.id,
            integrationId: op.integration_id,
            kind: op.kind,
            state: op.state,
            name: String(input.name ?? ''),
            type: input.type_label ?? input.type ?? null,
            from: input.from ?? null,
            serverId: op.server_id,
            machineId: op.machine_id,
            machineName: machine?.name ?? null,
            error: op.error,
            note: ServerOperations.note(op),
            command: op.kind === ServerOperations.CREATE && (result.runner ?? null) === 'manual' && op.active() ? ServerOperations.secret(input.command ?? null) : null,
            steps: steps.map((key, index) => ({
                key,
                label: labels[key],
                state: index < at ? 'done' : index === at && op.state === 'failed' ? 'failed' : index === at ? 'current' : 'todo',
            })),
            createdAt: op.created_at?.toIso8601String() ?? null,
            finishedAt: op.finished_at?.toIso8601String() ?? null,
        };
    }

    private static note(op: IntegrationOperation): string | null {
        const result = op.result ?? {};
        if (op.kind === ServerOperations.RESIZE) {
            return op.state === 'done' && (result.waits_for_restart ?? false) ? t('Saved. The new size applies the next time it restarts.') : null;
        }
        if (!op.active()) return null;

        switch (result.runner ?? null) {
            case 'waiting':
                return t('Waiting for its guest agent to answer, to run the install.');
            case 'running':
            case 'ran':
                return t('Installing ServerOS through the guest agent.');
            case 'manual':
                return (result.why ?? null) === 'silent'
                    ? t('Its guest agent didn’t answer, so run this on it as root. It joins when it’s done.')
                    : t('It has no guest agent, so run this on it as root. It joins when it’s done.');
            default:
                return null;
        }
    }

    private static secret(value: unknown): string | null {
        if (typeof value !== 'string' || value === '') return null;
        try {
            return decryptString(value);
        } catch {
            return null;
        }
    }

    /** The end of a command's output, without anything that looks like a join token. */
    private static tail(output: string): string {
        output = output.replace(/[a-f0-9]{64}/gi, '…').trim();
        output = Array.from(output).length > 300 ? '…' + mbSubstr(output, -300) : output;

        return output === '' ? t('no output') : output;
    }

    private static sentence(text: string): string {
        text = text.trim();

        return text === '' ? '' : /[.!?]$/u.test(text) ? text : text + '.';
    }
}
