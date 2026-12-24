/**
 * App\Support\Backups\BackupReceivers (app/Support/Backups/BackupReceivers.php): machines
 * that take other machines' backups over SFTP. Each destination on a machine has its own
 * key, and the machine is always told the full list, so a key the panel no longer has (a
 * removed destination, or one rotated after a machine moved) stops working there too.
 *
 *   await BackupReceivers.make().setUp(destination, user);
 */
import { app } from '@/server/laravel/container';
import { BackupDestination } from '@/server/models/BackupDestination';
import type { Machine } from '@/server/models/Machine';
import { MachineMove } from '@/server/models/MachineMove';
import type { User } from '@/server/models/User';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { ReceiverKey } from './ReceiverKey';

export class BackupReceivers {
    static readonly phpClass = 'App\\Support\\Backups\\BackupReceivers';

    constructor(
        private readonly keys: ReceiverKey = ReceiverKey.make(),
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
    ) {}

    /** app(BackupReceivers::class). */
    static make(): BackupReceivers {
        return app.make<BackupReceivers>(BackupReceivers.phpClass, () => new BackupReceivers());
    }

    /**
     * The keys every destination on this machine uses, and every move still
     * sending data to it (but `except`), so neither drops the other's key.
     */
    static async keysFor(machine: Machine, except: MachineMove | null = null): Promise<string[]> {
        const keys = [
            ...((await BackupDestination.query()
                .where('type', 'machine')
                .where('machine_id', machine.id)
                .whereNotNull('public_key')
                .orderBy('id')
                .pluck('public_key')) as unknown[]),
            ...((await MachineMove.query()
                .where('to_machine_id', machine.id)
                .whereIn('receiver_state', ['setting_up', 'ready'])
                .whereNotNull('public_key')
                .when(except !== null, (q) => q.whereKeyNot(except?.id))
                .orderBy('id')
                .pluck('public_key')) as unknown[]),
        ];

        return [...new Set(keys.filter((key): key is string => typeof key === 'string'))];
    }

    /**
     * Gives the destination a new key and sets its machine up to take it, dropping the old
     * one. Daemons from before key lists only add the key.
     */
    async setUp(destination: BackupDestination, by: User): Promise<void> {
        const pair = await this.keys.generate();
        await destination
            .forceFill({
                private_key: pair.private,
                public_key: pair.public,
                host_key: null,
                status: 'setting_up',
                status_message: null,
            })
            .save();

        const machine = await destination.related<Machine | null>('machine');
        if (machine === null) return;

        try {
            await this.queue.queue(
                machine,
                by,
                'backup_receiver',
                {
                    type: 'backup_receiver',
                    public_key: pair.public,
                    public_keys: await BackupReceivers.keysFor(machine),
                },
                null,
                120,
            );
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await destination.forceFill({ status: 'failed', status_message: e.message }).save();
        }
    }

    /**
     * Tells the machine which keys may still send to it, after a destination on it was
     * removed. A machine that's offline keeps the old key until its next set up.
     */
    async sync(machine: Machine, by: User): Promise<void> {
        try {
            await this.queue.queue(
                machine,
                by,
                'backup_receiver',
                {
                    type: 'backup_receiver',
                    public_key: '',
                    public_keys: await BackupReceivers.keysFor(machine),
                },
                null,
                120,
            );
        } catch (e) {
            // Offline or not allowed to take work: nothing more to do here.
            if (!(e instanceof RuntimeException)) throw e;
        }
    }
}
