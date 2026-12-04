/**
 * App\Support\Integrations\Tailscale\TailnetChanges: putting machines on a tailnet and
 * taking them off. Joining makes a one-off, pre-authorized key, deploys Tailscale with it
 * (TailscaleInstall) and waits for the device to turn up, then links it to the machine and
 * revokes the key. Leaving logs out on the machine, removes the container and deletes the
 * device. When the daemon can't do it, the commands to run by hand are offered instead,
 * and the device is still found and linked.
 */
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { TailscaleChange } from '@/server/models/TailscaleChange';
import { TailscaleDevice } from '@/server/models/TailscaleDevice';
import type { User } from '@/server/models/User';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { IntegrationFailed } from '../IntegrationFailed';
import { asRecord, mbSubstr } from '../php';
import { rtrim } from '@/server/laravel/php';
import type { TailscaleKey } from './TailscaleClient';
import { TailnetRefused } from './TailnetRefused';
import { TailscaleDevices } from './TailscaleDevices';
import { TailscaleInstall } from './TailscaleInstall';
import { TailscaleProvider } from './TailscaleProvider';

type Json = Record<string, unknown>;

const WAIT = 5;
const CONNECT_MINUTES = 5;
const LOST_MINUTES = 45;
const MAX_CHECKS = 400;

function t(text: string, replace: Record<string, string | number> = {}): string {
    return __(text, replace);
}

async function dispatchAdvance(changeId: number, seconds: number): Promise<void> {
    const { AdvanceTailnetChange } = await import('@/server/jobs/AdvanceTailnetChange');
    await AdvanceTailnetChange.dispatch(changeId).delay(now().addSeconds(seconds));
}

export class TailnetChanges {
    static readonly KEY = 'App\\Support\\Integrations\\Tailscale\\TailnetChanges';

    static readonly STEPS: Record<string, string[]> = {
        [TailscaleChange.JOIN]: ['install', 'connect'],
        [TailscaleChange.LEAVE]: ['logout', 'remove', 'delete'],
    };

    constructor(
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly devices: TailscaleDevices = TailscaleDevices.make(),
    ) {}

    static make(): TailnetChanges {
        return app.bound(TailnetChanges.KEY) ? app.make<TailnetChanges>(TailnetChanges.KEY) : new TailnetChanges();
    }

    /** Why ServerOS can't install Tailscale on the machine itself right now, or null when it can. */
    static async blocker(machine: Machine): Promise<string | null> {
        if (TailscaleInstall.native(machine)) {
            return t('Tailscale already runs on :name outside ServerOS, so it isn’t installed again. Log it in to this tailnet with the commands instead.', { name: machine.name });
        }
        const reason = await DaemonJobQueue.make().unavailable(machine, 'deploy');

        return reason === null ? null : t(reason);
    }

    static async active(machine: Machine): Promise<TailscaleChange | null> {
        await TailnetChanges.expireLost();

        return TailscaleChange.query().where('machine_id', machine.id).where('state', TailscaleChange.RUNNING).latest('id').first();
    }

    static async expireLost(): Promise<void> {
        await TailscaleChange.query()
            .where('state', TailscaleChange.RUNNING)
            .where('updated_at', '<', now().subMinutes(LOST_MINUTES))
            .update({
                state: 'failed',
                error: t('ServerOS lost track of this. Check the machine in the Tailscale admin console.'),
                finished_at: now(),
                updated_at: now(),
            });
    }

    /** @throws TailnetRefused */
    async join(integration: Integration, machine: Machine, user: User): Promise<TailscaleChange> {
        await this.guard(integration, machine);
        const reason = await TailnetChanges.blocker(machine);
        if (reason !== null) throw new TailnetRefused(reason, true);

        const tags = TailscaleProvider.tags(integration);
        const hostname = TailscaleInstall.hostname(machine);
        const key = await this.key(integration, machine, tags);

        let job: DaemonJob;
        try {
            // A deploy pulls the image and starts it: a slow mirror can take a few minutes.
            job = await this.queue.queue(machine, user, 'deploy', TailscaleInstall.job(hostname, tags), TailscaleInstall.SERVICE, 600, { secretEnv: { [TailscaleInstall.KEY_ENV]: key.key } });
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await this.revoke(integration, key.id);

            throw new TailnetRefused(e.message, true);
        }

        const change = await TailscaleChange.query().create({
            integration_id: integration.id,
            machine_id: machine.id,
            user_id: user.id,
            kind: TailscaleChange.JOIN,
            state: TailscaleChange.RUNNING,
            step: 'install',
            hostname,
            tags,
            key_id: key.id,
            key_expires_at: now().addMinutes(TailscaleInstall.keyMinutes()),
            job_id: job.id,
            step_started_at: now(),
        });
        await dispatchAdvance(change.id, WAIT);

        return change;
    }

    /**
     * A one-off key and the commands to run it with, for when the daemon can't do it. The
     * key is handed back once and never kept; the device is still looked for until the key
     * runs out. @throws TailnetRefused
     */
    async commands(integration: Integration, machine: Machine, user: User): Promise<{ change: TailscaleChange; commands: string[] }> {
        await this.guard(integration, machine);
        const tags = TailscaleProvider.tags(integration);
        const hostname = TailscaleInstall.hostname(machine);
        const key = await this.key(integration, machine, tags);

        const change = await TailscaleChange.query().create({
            integration_id: integration.id,
            machine_id: machine.id,
            user_id: user.id,
            kind: TailscaleChange.JOIN,
            state: TailscaleChange.RUNNING,
            step: 'connect',
            manual: true,
            hostname,
            tags,
            key_id: key.id,
            key_expires_at: now().addMinutes(TailscaleInstall.keyMinutes()),
            step_started_at: now(),
        });
        await dispatchAdvance(change.id, WAIT * 2);

        return {
            change,
            commands: TailscaleInstall.joinCommands(key.key, hostname, tags, TailscaleInstall.native(machine) || TailscaleInstall.container(machine) !== null),
        };
    }

    /**
     * Takes the machine off the tailnet: logs out and removes Tailscale on the machine when
     * ServerOS runs it there, then deletes the device. When the daemon can't, the device is
     * deleted now and the commands to clean up the machine come back. @throws TailnetRefused
     */
    async leave(device: TailscaleDevice, user: User): Promise<{ change: TailscaleChange; commands: string[] | null }> {
        const machine = await device.related<Machine | null>('machine');
        if (machine === null) throw new TailnetRefused(t('This device isn’t one of your machines.'));
        const integration = await device.related<Integration>('integration');
        if ((await TailnetChanges.active(machine)) !== null) {
            throw new TailnetRefused(t(':name is already being changed. Wait for that to finish.', { name: machine.name }));
        }
        const base = {
            integration_id: integration.id,
            machine_id: machine.id,
            user_id: user.id,
            kind: TailscaleChange.LEAVE,
            state: TailscaleChange.RUNNING,
            hostname: mbSubstr(device.hostname !== '' ? device.hostname : TailscaleInstall.hostname(machine), 0, 63),
            device_id: device.device_id,
            step_started_at: now(),
        };

        const container = TailscaleInstall.container(machine);
        if (container !== null && (await this.queue.unavailable(machine, 'service_exec')) === null) {
            try {
                const job = await this.queue.queue(
                    machine,
                    user,
                    'service_exec',
                    { type: 'service_exec', service: String(container.key), command: 'tailscale logout', timeout_secs: 60 },
                    String(container.key),
                    120,
                );
                const change = await TailscaleChange.query().create({ ...base, step: 'logout', job_id: job.id });
                await dispatchAdvance(change.id, WAIT);

                return { change, commands: null };
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
            }
        }

        const commands = TailscaleInstall.leaveCommands(machine);
        const change = await TailscaleChange.query().create({ ...base, step: 'delete', manual: true });
        try {
            await this.deleteDevice(change);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            await this.fail(change, e.message);

            throw new TailnetRefused(e.message);
        }

        return { change: await change.refresh(), commands };
    }

    /** Seconds until the next look, or null when there's nothing more to do. */
    async advance(change: TailscaleChange): Promise<number | null> {
        if (!change.active()) return null;
        const integration = await change.related<Integration>('integration');
        if (!(integration.integrationProvider() instanceof TailscaleProvider)) {
            await this.fail(change, t('The Tailscale account this belonged to was disconnected.'));

            return null;
        }
        change.checks++;
        if (change.checks > MAX_CHECKS) {
            await this.fail(change, t('It took too long. Check the machine in the Tailscale admin console.'));

            return null;
        }

        let wait: number | null;
        try {
            wait = change.kind === TailscaleChange.JOIN ? await this.advanceJoin(change) : await this.advanceLeave(change);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            if ([IntegrationFailed.UNAVAILABLE, IntegrationFailed.RATE_LIMITED].includes(e.reason)) {
                await change.save();

                return 30;
            }
            await this.fail(change, e.message);

            return null;
        }

        if (change.active()) await change.save();

        return change.active() ? wait : null;
    }

    async giveUp(change: TailscaleChange): Promise<void> {
        await this.fail(change, t('Something went wrong on ServerOS’s side. Check the machine in the Tailscale admin console.'));
    }

    private async advanceJoin(change: TailscaleChange): Promise<number | null> {
        const integration = await change.related<Integration>('integration');
        const machine = await change.related<Machine>('machine');
        if (change.step === 'install') {
            const job = change.job_id === null ? null : await DaemonJob.query().find(change.job_id);
            if (job === null) {
                await this.revoke(integration, change.key_id);
                await this.fail(change, t('The job on the machine is gone. Try again.'));

                return null;
            }
            if (job.isActive() && !job.isStale()) return WAIT;
            if (job.state !== 'succeeded') {
                await this.revoke(integration, change.key_id);
                await this.fail(change, TailnetChanges.jobFailure(job, machine), true);

                return null;
            }
            change.step = 'connect';
            change.step_started_at = now();
        }

        const rows = await this.devices.sync(integration);
        const since = change.created_at?.subMinutes(2) ?? now().subHour();
        const found =
            rows.find((row) => row.machine_id === change.machine_id && row.linked_by === TailscaleDevice.JOINED) ??
            rows
                .filter(
                    (row) =>
                        row.hostname.toLowerCase() === String(change.hostname).toLowerCase() &&
                        (row.machine_id === null || row.machine_id === change.machine_id) &&
                        (row.created_at_tailnet === null || row.created_at_tailnet.gte(since)),
                )
                .map((row, index) => ({ row, index }))
                .sort((a, b) => (b.row.created_at_tailnet?.getTimestamp() ?? 0) - (a.row.created_at_tailnet?.getTimestamp() ?? 0) || a.index - b.index)
                .map(({ row }) => row)[0] ??
            null;

        if (found !== null) {
            await TailscaleDevice.query()
                .where('integration_id', change.integration_id)
                .where('machine_id', change.machine_id)
                .whereKeyNot(found.id)
                .update({ machine_id: null, linked_by: null });
            await found.forceFill({ machine_id: change.machine_id, linked_by: TailscaleDevice.JOINED }).save();
            await this.revoke(integration, change.key_id);
            await this.finish(change, { name: found.name, address: found.address() }, found.device_id);

            return null;
        }

        const limit = change.manual && change.key_expires_at !== null ? change.key_expires_at.addMinutes(2) : (change.step_started_at ?? now()).addMinutes(CONNECT_MINUTES);
        if (now().gt(limit)) {
            await this.revoke(integration, change.key_id);
            await this.fail(
                change,
                change.manual
                    ? t(':name didn’t turn up on the tailnet before its key ran out. Make new commands and run them again.', { name: machine.name })
                    : t('Tailscale started on :name but it didn’t turn up on the tailnet. The tailscale service’s logs on its page say why.', { name: machine.name }),
                true,
            );

            return null;
        }

        return change.manual ? WAIT * 2 : WAIT;
    }

    private async advanceLeave(change: TailscaleChange): Promise<number | null> {
        const machine = await change.related<Machine>('machine');
        if (change.step === 'logout' || change.step === 'remove') {
            const job = change.job_id === null ? null : await DaemonJob.query().find(change.job_id);
            if (job !== null && job.isActive() && !job.isStale()) return WAIT;
            if (change.step === 'logout') {
                change.step = 'remove';
                change.step_started_at = now();
                change.job_id = null;
                const container = TailscaleInstall.container(machine);
                const user = await change.related<User | null>('user');
                if (container !== null && user !== null) {
                    try {
                        const remove = await this.queue.queue(machine, user, 'service_remove', { type: 'service_remove', service: String(container.key), delete_data: true }, String(container.key));
                        change.job_id = remove.id;

                        return WAIT;
                    } catch (e) {
                        if (!(e instanceof RuntimeException)) throw e;
                        change.result = { ...(change.result ?? {}), cleanup: e.message };
                    }
                }
            } else if (job !== null && job.state !== 'succeeded') {
                change.result = { ...(change.result ?? {}), cleanup: TailnetChanges.jobFailure(job, machine) };
            }
            change.step = 'delete';
            change.step_started_at = now();
        }

        await this.deleteDevice(change);

        return null;
    }

    /** @throws IntegrationFailed */
    private async deleteDevice(change: TailscaleChange): Promise<void> {
        const integration = await change.related<Integration>('integration');
        const provider = integration.integrationProvider();
        if (change.device_id !== null && provider instanceof TailscaleProvider) {
            await provider.client(integration).deleteDevice(change.device_id);
            await TailscaleDevice.query().where('integration_id', change.integration_id).where('device_id', change.device_id).delete();
        }
        await this.finish(change, change.result ?? {});
    }

    /** @throws TailnetRefused */
    private async key(integration: Integration, machine: Machine, tags: string[]): Promise<TailscaleKey> {
        const provider = integration.integrationProvider();
        if (!(provider instanceof TailscaleProvider)) throw new TailnetRefused(t('This account isn’t a Tailscale account.'));
        if (integration.meta?.oauth && tags.length === 0) {
            throw new TailnetRefused(t('Keys made by an OAuth client need a tag. Add one on the Tailscale account’s page.'));
        }

        try {
            return await provider.client(integration).createKey(tags, TailscaleInstall.keyMinutes() * 60, 'ServerOS ' + machine.name);
        } catch (e) {
            if (e instanceof IntegrationFailed) throw new TailnetRefused(e.message);
            throw e;
        }
    }

    /** @throws TailnetRefused */
    private async guard(integration: Integration, machine: Machine): Promise<void> {
        if (integration.status === Integration.FAILING) {
            throw new TailnetRefused(t('Tailscale stopped taking this account’s token. Connect it again first.'));
        }
        const device = await TailscaleDevice.query().where('integration_id', integration.id).where('machine_id', machine.id).first();
        if (device !== null) {
            throw new TailnetRefused(t(':name is already on this tailnet, as :device.', { name: machine.name, device: device.name }));
        }
        if ((await TailnetChanges.active(machine)) !== null) {
            throw new TailnetRefused(t(':name is already being changed. Wait for that to finish.', { name: machine.name }));
        }
    }

    private async revoke(integration: Integration, keyId: string | null): Promise<void> {
        const provider = integration.integrationProvider();
        if (keyId === null || !(provider instanceof TailscaleProvider)) return;
        try {
            await provider.client(integration).deleteKey(keyId);
        } catch (e) {
            // A one-off key is spent once used, and runs out in minutes anyway.
            if (!(e instanceof IntegrationFailed)) throw e;
        }
    }

    static jobFailure(job: DaemonJob, machine: Machine): string {
        const error = asRecord(job.error);
        const message = String(error.message ?? '');
        const lower = message.toLowerCase();

        if (job.isStale()) return t(':name stopped answering while it was working on this.', { name: machine.name });
        if (lower.includes('read-only') || (error.phase ?? null) === 'policy') {
            return t('The daemon on :name is in read-only mode, so it can’t change the machine.', { name: machine.name });
        }
        if (lower.includes('docker') && (lower.includes('not found') || lower.includes('no such file') || lower.includes('cannot connect'))) {
            return t('Docker isn’t running on :name, and ServerOS runs Tailscale in a container.', { name: machine.name });
        }
        if (message !== '') return t('It didn’t work on :name: :reason', { name: machine.name, reason: rtrim(message, '.') + '.' });

        return t('It didn’t work on :name. Its job log says why.', { name: machine.name });
    }

    private async finish(change: TailscaleChange, result: Json, deviceId: string | null = null): Promise<void> {
        await change
            .forceFill({
                state: 'done',
                result: Object.keys(result).length === 0 ? null : result,
                device_id: deviceId ?? change.device_id,
                error: null,
                finished_at: now(),
            })
            .save();
    }

    private async fail(change: TailscaleChange, message: string, manual = false): Promise<void> {
        await change
            .forceFill({
                state: 'failed',
                error: mbSubstr(message, 0, 1000),
                result: { ...(change.result ?? {}), manual: manual || change.manual },
                finished_at: now(),
            })
            .save();
    }

    static async props(change: TailscaleChange): Promise<Json> {
        const plan = change.manual && change.kind === TailscaleChange.JOIN ? ['connect'] : (TailnetChanges.STEPS[change.kind] ?? []);
        const at = plan.indexOf(String(change.step));
        const labels: Record<string, string> = {
            install: t('Install Tailscale'),
            connect: change.manual ? t('Waiting for the machine to join') : t('Join the tailnet'),
            logout: t('Log out'),
            remove: t('Remove Tailscale'),
            delete: t('Delete the device'),
        };
        const job = change.active() && change.job_id !== null ? await DaemonJob.query().find(change.job_id) : null;
        const result = asRecord(change.result);
        const filtered: Json = {};
        for (const key of ['name', 'address', 'cleanup']) {
            if (typeof result[key] === 'string' && result[key] !== '') filtered[key] = result[key];
        }

        return {
            id: change.id,
            kind: change.kind,
            state: change.state,
            step: change.step,
            manual: change.manual,
            canRunCommands: Boolean(result.manual ?? false),
            steps: plan.map((step, index) => ({
                key: step,
                label: labels[step],
                state: change.state === 'done' ? 'done' : at === -1 ? 'todo' : index < at ? 'done' : index === at ? (change.state === 'failed' ? 'failed' : 'current') : 'todo',
            })),
            phase: job?.phase ?? null,
            jobId: change.job_id,
            hostname: change.hostname,
            error: change.error,
            result: Object.keys(filtered).length === 0 ? [] : filtered,
            keyExpiresAt: change.key_expires_at?.toIso8601String() ?? null,
            createdAt: change.created_at?.toIso8601String() ?? null,
            finishedAt: change.finished_at?.toIso8601String() ?? null,
        };
    }
}
