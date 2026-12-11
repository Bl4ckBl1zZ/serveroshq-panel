/**
 * App\Support\Backups\BackupDestinations (app/Support/Backups/BackupDestinations.php): adding,
 * checking and removing backup destinations, the same way from the Backups page, the API and MCP.
 */
import { app } from '@/server/laravel/container';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { ValidationException, Validator } from '@/server/laravel/validation';
import { BackupDestination } from '@/server/models/BackupDestination';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { BackupStorage } from '@/server/support/Integrations/Storage/BackupStorage';
import { BackupReceivers } from './BackupReceivers';
import { S3Probe, type S3Settings } from './S3Probe';

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';

export class BackupDestinations {
    static readonly phpClass = 'App\\Support\\Backups\\BackupDestinations';

    /** Adds, edits and checks one person can make in a minute, all together. */
    static readonly PER_MINUTE = 20;

    constructor(
        private readonly probe: S3Probe = S3Probe.make(),
        private readonly receivers: BackupReceivers = BackupReceivers.make(),
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly storage: BackupStorage = BackupStorage.make(),
    ) {}

    /** app(BackupDestinations::class). */
    static make(): BackupDestinations {
        return app.make<BackupDestinations>(BackupDestinations.phpClass, () => new BackupDestinations());
    }

    /**
     * Checks an S3 bucket's fields and that it takes a test upload. A blank secret keeps the
     * current one when editing. Throws a ValidationException with a `probe` error when the
     * bucket turns the upload down.
     */
    async s3(input: Record<string, unknown>, current: Record<string, unknown> | null = null): Promise<{ name: string; settings: S3Settings }> {
        const data = await Validator.make(input, {
            name: ['required', 'string', 'max:60'],
            endpoint: ['required', 'string', 'max:253'],
            region: ['required', 'string', 'max:64', 'regex:/^[a-z0-9-]+$/i'],
            bucket: ['required', 'string', 'min:3', 'max:63', 'regex:/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/'],
            access_key: ['required', 'string', 'max:200'],
            secret_key: [current === null ? 'required' : 'nullable', 'string', 'max:200'],
            path_style: ['boolean'],
            prefix: ['nullable', 'string', 'max:200', 'regex:/^[A-Za-z0-9._\\/-]*$/'],
        }).validate();

        const typed = String(data.endpoint)
            .trim()
            .replace(/\/+$/, '')
            .replace(/^https?:\/\//i, '')
            .toLowerCase();
        if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?$/.test(typed)) {
            throw ValidationException.withMessages({ endpoint: "Use the storage endpoint's host, like s3.eu-west-2.amazonaws.com." });
        }
        // The Host header never carries the default port, so the signature mustn't either.
        const endpoint = typed.replace(/:443$/, '');

        const settings: S3Settings = {
            endpoint,
            region: String(data.region).toLowerCase(),
            bucket: String(data.bucket),
            access_key: String(data.access_key).trim(),
            secret_key: filled(data.secret_key) ? String(data.secret_key).trim() : String(current?.secret_key ?? ''),
            path_style: truthy(data.path_style ?? false),
            prefix: String(data.prefix ?? '').replace(/^\/+|\/+$/g, ''),
        };

        const problem = await this.probe.check(settings);
        if (problem !== null) throw ValidationException.withMessages({ probe: problem });

        return { name: String(data.name).trim(), settings };
    }

    async addS3(workspace: Workspace, input: Record<string, unknown>): Promise<BackupDestination> {
        const data = await this.s3(input);
        const destination = new BackupDestination({ type: 's3', name: data.name, settings: data.settings });
        destination.workspace_id = workspace.id;
        await destination.save();

        return destination;
    }

    /** Sets another machine up to take backups over SFTP. A `machine_id` error when the machine can't take the work. */
    async addMachine(workspace: Workspace, name: string, machine: Machine, by: User): Promise<BackupDestination> {
        const reason = await this.queue.unavailable(machine);
        if (reason !== null) throw ValidationException.withMessages({ machine_id: reason });

        const destination = new BackupDestination({ type: 'machine', name: name.trim(), machine_id: machine.id });
        destination.workspace_id = workspace.id;
        await destination.save();
        await this.receivers.setUp(destination, by);

        return destination;
    }

    /**
     * Why backups can't go there right now, or null when they can. A bucket gets a test upload;
     * a machine is checked for being set up and online. A bucket's endpoint is never named.
     */
    async check(destination: BackupDestination): Promise<string | null> {
        if (destination.type === 's3') {
            const s = (destination.settings ?? {}) as Record<string, unknown>;
            const endpoint = String(s.endpoint ?? '');
            const problem = await this.probe.check({
                endpoint,
                region: String(s.region ?? ''),
                bucket: String(s.bucket ?? ''),
                access_key: String(s.access_key ?? ''),
                secret_key: String(s.secret_key ?? ''),
                path_style: truthy(s.path_style ?? false),
                prefix: String(s.prefix ?? ''),
            });

            // The answer never shows the endpoint, as destination lists don't (str_ireplace).
            return problem === null || endpoint === '' ? problem : problem.replace(new RegExp(endpoint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), 'the storage endpoint');
        }

        const machine = await destination.related<Machine | null>('machine');
        if (machine === null) return 'The machine that took these backups was removed.';
        if (destination.status === 'setting_up') return `${machine.name} is still being set up to take backups.`;
        if (destination.status === 'failed') return destination.status_message ?? `Setting ${machine.name} up to take backups failed.`;

        return this.queue.unavailable(machine);
    }

    /** Removes a destination. Machines that used it stop backing up, and its key stops working on the machine that took its backups. Backups already there are left alone. */
    async remove(destination: BackupDestination, by: User): Promise<void> {
        await destination.machines().update({ backup_schedule: 'off' });
        const receiver = destination.type === 'machine' ? await destination.related<Machine | null>('machine') : null;
        await this.storage.destinationRemoved(destination);
        await destination.delete();
        if (receiver !== null) {
            await this.receivers.sync(receiver, by);
        }
    }

    /**
     * Counts one add, edit or check by this person in this workspace, from the Backups page,
     * the API and MCP alike, since each can mean a test upload. Returns the seconds to wait
     * once they've had 20 in a minute, or null. The count goes up before it's compared, so
     * requests sent at the same moment can't all get in under the limit.
     */
    static async throttle(workspace: Workspace, user: User): Promise<number | null> {
        const key = `backup-destinations:${workspace.id}:${user.id}`;

        return (await RateLimiter.hit(key, 60)) > BackupDestinations.PER_MINUTE ? Math.max(1, await RateLimiter.availableIn(key)) : null;
    }

    /** Shows the end of an access key so people can tell keys apart, never the whole of it. */
    static maskKey(key: string): string {
        return key.length >= 12 ? '…' + key.slice(-4) : '…';
    }
}
