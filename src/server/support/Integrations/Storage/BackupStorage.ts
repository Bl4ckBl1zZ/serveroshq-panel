/**
 * App\Support\Integrations\Storage\BackupStorage (app/Support/Integrations/Storage/BackupStorage.php):
 * setting backups up in a connected storage account: a private bucket named after the
 * workspace, a key that can only reach it, the lifecycle rules, the backup destination with
 * that key, and the machines that back up there. Buckets and the files in them are never
 * deleted from here.
 *
 *   const { bucket, warning } = await BackupStorage.make().setUp(integration, provider, user, { machines: [1] });
 */
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { __, transChoice, type Replace } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { BackupDestination } from '@/server/models/BackupDestination';
import { Integration } from '@/server/models/Integration';
import { IntegrationBucket } from '@/server/models/IntegrationBucket';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { numberFormat } from '@/server/support/Ai/php';
import { S3Probe, type S3Settings } from '@/server/support/Backups/S3Probe';
import { IntegrationCatalogue } from '../IntegrationCatalogue';
import { IntegrationFailed } from '../IntegrationFailed';
import type { Provider } from '../Provider';
import { mbSubstr } from '../php';
import type { MadeBucket } from './MadeBucket';
import { NewBucket } from './NewBucket';
import { storesBackups, type StoresBackups } from './StoresBackups';

export interface Choices {
    name?: string | null;
    keep_days?: number | null;
    location?: string | null;
    jurisdiction?: string | null;
    machines?: number[];
    schedule?: string | null;
}

type StorageProvider = Provider & StoresBackups;

export class BackupStorage {
    static readonly phpClass = 'App\\Support\\Integrations\\Storage\\BackupStorage';

    static readonly KEEP_DAYS = [30, 90, 180, 365];

    static readonly SCHEDULES = ['daily', 'weekly'];

    private static readonly USAGE_MINUTES = 60;

    private static readonly NAME_TRIES = 4;

    constructor(private readonly probe: S3Probe = S3Probe.make()) {}

    /** app(BackupStorage::class). */
    static make(): BackupStorage {
        return app.make<BackupStorage>(BackupStorage.phpClass, () => new BackupStorage());
    }

    static suggestedName(workspace: Workspace): string {
        let slug = workspace.slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        slug = slug.slice(0, 63 - 'serveros--backups'.length).replace(/^-+|-+$/g, '');

        return slug === '' ? 'serveros-backups' : `serveros-${slug}-backups`;
    }

    /**
     * Makes the bucket, then its key and destination, and sends the chosen machines' backups
     * there. A bucket that was made stays recorded even when a later step fails, so trying
     * again carries on from it.
     *
     * @throws IntegrationFailed
     */
    async setUp(integration: Integration, provider: StorageProvider, user: User, choices: Choices): Promise<{ bucket: IntegrationBucket; warning: string | null }> {
        const workspace = await integration.related<Workspace>('workspace');
        const location = choices.location ?? '';
        const jurisdiction = choices.jurisdiction ?? '';
        const plan = new NewBucket(BackupStorage.suggestedName(workspace), choices.keep_days ?? null, location !== '' ? location : null, jurisdiction !== '' ? String(jurisdiction) : 'default', workspace.slug);
        let name = BackupStorage.free(plan.name, await provider.bucketNames(integration, plan));
        let made: MadeBucket | null = null;

        for (let attempt = 1; made === null; attempt++) {
            try {
                made = await provider.createBucket(integration, plan.named(name));
            } catch (e) {
                if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.CONFLICT || attempt >= BackupStorage.NAME_TRIES) throw e;
                name = plan.name.slice(0, 57) + '-' + Str.random(5).toLowerCase();
            }
        }

        const bucket = await IntegrationBucket.query().create({
            integration_id: integration.id,
            bucket: made.name,
            bucket_id: made.id,
            endpoint: made.endpoint,
            region: made.region,
            location: made.location,
            jurisdiction: made.jurisdiction,
            keep_days: plan.keepDays,
            state: IntegrationBucket.FAILED,
            pending: {
                machines: (choices.machines ?? []).map((id) => Math.trunc(Number(id))),
                schedule: BackupStorage.SCHEDULES.includes(String(choices.schedule ?? '')) ? choices.schedule : 'daily',
                name: String(choices.name ?? '').trim(),
            },
            created_by: user.id,
        });

        return { bucket, warning: await this.finish(bucket, provider, user) };
    }

    /**
     * Applies what the bucket needs, makes its key and its destination. Returns a warning
     * when the test upload didn't go through yet.
     *
     * @throws IntegrationFailed
     */
    async finish(bucket: IntegrationBucket, provider: StorageProvider, user: User): Promise<string | null> {
        const integration = await bucket.related<Integration>('integration');
        let key;

        try {
            await provider.prepare(integration, bucket);
            if (bucket.backup_destination_id !== null) {
                await bucket.forceFill({ state: IntegrationBucket.READY, error: null }).save();

                return null;
            }
            if (bucket.key_id !== null) {
                await provider.deleteKey(integration, bucket);
                await bucket.forceFill({ key_id: null, key_kind: null }).save();
            }
            key = await provider.createKey(integration, bucket);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            await bucket.forceFill({ state: IntegrationBucket.FAILED, error: e.message }).save();

            throw e;
        }

        if (key === null) {
            await bucket.forceFill({ state: IntegrationBucket.NEEDS_KEYS, error: null }).save();

            return null;
        }
        await bucket.forceFill({ key_id: key.id, key_kind: key.kind }).save();

        return this.connect(bucket, provider, key.accessKey, key.secretKey, user);
    }

    /**
     * Keys someone made by hand, for an account that can't make them. They're checked with a
     * test upload first, and never deleted by ServerOS. Returns why they don't work, or null
     * when they're in.
     */
    async addKeys(bucket: IntegrationBucket, provider: StorageProvider, access: string, secret: string, user: User): Promise<string | null> {
        const problem = await this.probe.check(this.settings(bucket, provider, access, secret));
        if (problem !== null) return problem;
        await this.connect(bucket, provider, access, secret, user, true);

        return null;
    }

    /** @throws IntegrationFailed */
    async retention(bucket: IntegrationBucket, provider: StorageProvider, days: number | null): Promise<boolean> {
        if (bucket.keep_days === days) return false;
        const before = bucket.keep_days;
        bucket.keep_days = days;
        try {
            await provider.setRetention(await bucket.related<Integration>('integration'), bucket);
        } catch (e) {
            bucket.keep_days = before;

            throw e;
        }
        await bucket.save();

        return true;
    }

    /**
     * Sends exactly these machines' backups to the bucket: each keeps its schedule, or takes
     * `schedule` when it had none, and ones left out stop backing up. With onlyAdd, machines
     * already there are left alone. Returns how many machines changed.
     */
    async choose(bucket: IntegrationBucket, ids: number[], schedule: string, user: User, onlyAdd = false): Promise<number> {
        const destination = await bucket.related<BackupDestination | null>('destination');
        if (destination === null) return 0;
        const integration = await bucket.related<Integration>('integration');
        const workspace = await integration.related<Workspace>('workspace');
        let changed = 0;
        const machines = await workspace
            .machines()
            .where((q) => {
                q.whereIn('id', ids);
                if (!onlyAdd) q.orWhere('backup_destination_id', destination.id);
            })
            .orderBy('name')
            .get();

        for (const machine of machines) {
            const wanted = ids.includes(machine.id);
            machine.forceFill(
                wanted
                    ? { backup_destination_id: destination.id, backup_schedule: machine.backup_schedule !== 'off' ? machine.backup_schedule : schedule }
                    : { backup_destination_id: null, backup_schedule: 'off' },
            );
            if (!machine.isDirty()) continue;
            await machine.save();
            changed++;
            await Activity.record(workspace, 'backups.schedule', machine.name, machine, user, {
                schedule: machine.backup_schedule,
                destination: wanted ? destination.name : null,
            });
        }

        return changed;
    }

    /** Takes back the key ServerOS made when its destination is removed on the Backups page; the bucket stays. */
    async destinationRemoved(destination: BackupDestination): Promise<void> {
        const bucket = await IntegrationBucket.query().where('backup_destination_id', destination.id).with('integration').first();
        if (bucket === null) return;
        const integration = await bucket.related<Integration>('integration');
        const provider = integration.integrationProvider();
        if (bucket.key_id === null || !storesBackups(provider)) {
            await bucket.delete();

            return;
        }

        try {
            await provider.deleteKey(integration, bucket);
            await bucket.delete();
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            await bucket
                .forceFill({
                    state: IntegrationBucket.FAILED,
                    error: BackupStorage.t('ServerOS couldn’t delete the key it made for this bucket: :reason Delete it at :provider.', {
                        reason: e.message.replace(/\.+$/, '') + '.',
                        provider: provider.name(),
                    }),
                })
                .save();
        }
    }

    /** What disconnecting does with the buckets: with "keys" ticked, deletes each key ServerOS made and the destination that used it. */
    async disconnect(integration: Integration, provider: StorageProvider, chosen: string[]): Promise<string | null> {
        const buckets = await IntegrationBucket.query().where('integration_id', integration.id).with('destination').get();
        if (buckets.length === 0) return null;
        if (!chosen.includes('keys')) {
            return BackupStorage.t('Disconnected :name. The buckets, backups and keys stay at :provider, so backups keep going there.', { name: integration.label, provider: provider.name() });
        }

        let deleted = 0;
        const failed: string[] = [];
        const workspace = await integration.related<Workspace>('workspace');
        for (const bucket of buckets.filter((b) => b.key_id !== null)) {
            try {
                await provider.deleteKey(integration, bucket);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                failed.push(bucket.bucket);

                continue;
            }
            deleted++;
            const destination = await bucket.related<BackupDestination | null>('destination');
            if (destination !== null) {
                await destination.machines().update({ backup_schedule: 'off' });
                await destination.delete();
                await Activity.record(workspace, 'backup_destination.remove', destination.name);
            }
        }

        const done = transChoice(
            'Disconnected :name and deleted :count key ServerOS made. The buckets and backups stay at :provider.|Disconnected :name and deleted :count keys ServerOS made. The buckets and backups stay at :provider.',
            deleted,
            { name: integration.label, count: deleted, provider: provider.name() },
        );

        return failed.length === 0 ? done : done + ' ' + BackupStorage.t('The key for :buckets couldn’t be deleted, so backups still go there. Delete it at :provider.', { buckets: failed.join(', '), provider: provider.name() });
    }

    /** The Buckets tray on the account page. */
    async props(integration: Integration, provider: StorageProvider): Promise<Record<string, unknown>> {
        const buckets = await IntegrationBucket.query().where('integration_id', integration.id).with('destination').orderBy('id').get();
        const workspace = await integration.related<Workspace>('workspace');
        const machines = await workspace.machines().with('backupDestination').orderBy('name').get();

        for (const bucket of buckets) {
            if (bucket.state === IntegrationBucket.READY && (bucket.usage_checked_at === null || bucket.usage_checked_at.lt(now().subMinutes(BackupStorage.USAGE_MINUTES)))) {
                await this.refreshUsage(integration, provider, bucket);
            }
        }
        const price = provider.price();
        const rows: Record<string, unknown>[] = [];
        for (const bucket of buckets) rows.push(await this.bucketProps(integration, provider, bucket, machines, price));
        const machineRows: Record<string, unknown>[] = [];
        for (const machine of machines) {
            machineRows.push({
                id: machine.id,
                name: machine.name,
                destinationId: machine.backup_destination_id,
                destination: (await machine.related<BackupDestination | null>('backupDestination'))?.name ?? null,
                schedule: machine.backup_schedule,
            });
        }

        return {
            buckets: rows,
            suggestedName: BackupStorage.suggestedName(workspace),
            machines: machineRows,
            keepOptions: BackupStorage.KEEP_DAYS,
            options: provider.bucketOptions(),
            price: price.label,
            notes: provider.notes(integration),
            keepNote: provider.keepNote(),
        };
    }

    /** The storage providers ServerOS can set backups up in, for the Backups page: each connected account, or where to connect one. */
    static async shortcuts(workspace: Workspace): Promise<{ key: string; name: string; logo: string; accounts: { id: number; label: string; href: string }[]; connect: string }[]> {
        const catalogue = new Map(IntegrationCatalogue.all().map((entry) => [entry.key, entry]));
        const { IntegrationProviders } = await import('../IntegrationProviders');
        const out = [];
        for (const [key, provider] of Object.entries(IntegrationProviders.make().all())) {
            if (!storesBackups(provider)) continue;
            const accounts = await workspace.integrations().where('provider', key).where('status', Integration.CONNECTED).orderBy('label').get();
            out.push({
                key,
                name: provider.name(),
                logo: String(catalogue.get(key)?.logo ?? key),
                accounts: accounts.map((integration) => ({ id: integration.id, label: integration.label, href: '/integrations/' + integration.id + '?setup' })),
                connect: '/integrations?connect=' + key,
            });
        }

        return out;
    }

    /** Which account made each destination, for the Backups page. */
    static async madeBy(destinations: number[]): Promise<Record<number, { label: string; provider: string; href: string }>> {
        if (destinations.length === 0) return {};
        const out: Record<number, { label: string; provider: string; href: string }> = {};
        for (const bucket of await IntegrationBucket.query().whereIn('backup_destination_id', destinations).with('integration').get()) {
            const integration = await bucket.related<Integration>('integration');
            out[Math.trunc(Number(bucket.backup_destination_id))] = {
                label: integration.label,
                provider: integration.integrationProvider().name(),
                href: '/integrations/' + bucket.integration_id,
            };
        }

        return out;
    }

    async refreshUsage(integration: Integration, provider: StorageProvider, bucket: IntegrationBucket): Promise<void> {
        try {
            const usage = await provider.bucketUsage(integration, bucket);
            await bucket.forceFill({ usage, usage_error: null, usage_checked_at: now() }).save();
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            await bucket.forceFill({ usage_error: mbSubstr(e.message, 0, 500), usage_checked_at: now() }).save();
        }
    }

    static async summary(integration: Integration): Promise<string> {
        const buckets = await IntegrationBucket.query().where('integration_id', integration.id).get();
        if (buckets.length === 0) return BackupStorage.t('No bucket set up yet');
        const machines = await BackupStorage.machinesOf(buckets);
        const first = machines[0] ?? null;

        if (first === null) return transChoice(':count bucket, no backups yet|:count buckets, no backups yet', buckets.length, { count: buckets.length });
        if (machines.length === 1) return BackupStorage.t('Backups of :machine', { machine: first.name });

        return BackupStorage.t('Backups of :machine and :count more', { machine: first.name, count: machines.length - 1 });
    }

    static async usageLines(integration: Integration): Promise<string[]> {
        const buckets = await IntegrationBucket.query().where('integration_id', integration.id).orderBy('id').get();
        if (buckets.length === 0) return [BackupStorage.t('No bucket yet. Set up backups and ServerOS makes one here.')];

        const lines: string[] = [];
        for (const bucket of buckets) {
            const names = (await BackupStorage.machinesOf([bucket])).map((m) => m.name);
            if (bucket.state === IntegrationBucket.NEEDS_KEYS) lines.push(BackupStorage.t(':bucket needs an access key before backups can go there.', { bucket: bucket.bucket }));
            else if (bucket.backup_destination_id === null) lines.push(BackupStorage.t(':bucket isn’t a backup destination any more. It stays at the provider with its files.', { bucket: bucket.bucket }));
            else if (names.length === 0) lines.push(BackupStorage.t(':bucket is ready, but no machine backs up there yet.', { bucket: bucket.bucket }));
            else if (names.length <= 3) lines.push(BackupStorage.t('Backups of :machines go to :bucket.', { machines: names.join(', '), bucket: bucket.bucket }));
            else lines.push(BackupStorage.t('Backups of :count machines go to :bucket.', { count: names.length, bucket: bucket.bucket }));
        }

        return lines;
    }

    static async dependents(integration: Integration): Promise<string[]> {
        const out: string[] = [];
        for (const bucket of await IntegrationBucket.query().where('integration_id', integration.id).orderBy('id').get()) {
            const names = (await BackupStorage.machinesOf([bucket])).map((m) => m.name);
            if (names.length > 0) {
                out.push(
                    transChoice(
                        ':machines backs up to :bucket. It keeps backing up there after you disconnect, unless you also delete the keys ServerOS made.|:machines back up to :bucket. They keep backing up there after you disconnect, unless you also delete the keys ServerOS made.',
                        names.length,
                        { machines: names.length <= 3 ? names.join(', ') : transChoice(':count machine|:count machines', names.length, { count: names.length }), bucket: bucket.bucket },
                    ),
                );
            }
        }

        return out;
    }

    static async disconnectChoices(integration: Integration, provider: Provider): Promise<{ key: string; label: string; detail: string }[]> {
        const made = (await IntegrationBucket.query().where('integration_id', integration.id).whereNotNull('key_id').orderBy('id').pluck('bucket')) as string[];
        if (made.length === 0) return [];

        return [
            {
                key: 'keys',
                label: BackupStorage.t('Also delete the keys ServerOS made'),
                detail: BackupStorage.t('Backups to :buckets stop and their destinations are removed. The buckets and the backups in them stay at :provider.', { buckets: made.join(', '), provider: provider.name() }),
            },
        ];
    }

    private async bucketProps(integration: Integration, provider: StorageProvider, bucket: IntegrationBucket, machines: Machine[], price: { perGbMonth: number; label: string }): Promise<Record<string, unknown>> {
        const usage = bucket.usage;
        const bytes = usage !== null && typeof usage === 'object' ? Math.trunc(Number(usage.bytes ?? 0)) : null;
        const destination = await bucket.related<BackupDestination | null>('destination');

        return {
            id: bucket.id,
            name: bucket.bucket,
            endpoint: bucket.endpoint,
            region: bucket.region,
            location: bucket.location,
            jurisdiction: bucket.jurisdiction,
            state: bucket.state,
            error: bucket.error,
            keepDays: bucket.keep_days,
            keyMade: bucket.key_id !== null,
            destination: destination === null ? null : { id: destination.id, name: destination.name },
            machines: machines
                .filter((m) => bucket.backup_destination_id !== null && m.backup_destination_id === bucket.backup_destination_id)
                .map((m) => ({ id: m.id, name: m.name, schedule: m.backup_schedule })),
            waiting: (bucket.pending?.machines ?? []).length,
            usage:
                bytes === null
                    ? null
                    : {
                          bytes,
                          files: Math.trunc(Number(usage?.files ?? 0)),
                          more: Boolean(usage?.more ?? false),
                          checkedAt: bucket.usage_checked_at?.toIso8601String() ?? null,
                      },
            usageError: bucket.usage_error,
            cost: bytes === null ? null : BackupStorage.cost(bytes, price.perGbMonth),
            keysHelp: bucket.state === IntegrationBucket.NEEDS_KEYS ? provider.keysHelp(integration, bucket) : null,
        };
    }

    /** About what the stored bytes cost a month at the provider's list price, before any free allowance. */
    static cost(bytes: number, perGbMonth: number): string {
        const dollars = (bytes / 1_000_000_000) * perGbMonth;

        return dollars > 0 && dollars < 0.01 ? BackupStorage.t('under $0.01') : '$' + numberFormat(dollars, 2);
    }

    /** Sends the bucket's backups somewhere: makes its destination with these keys. Returns a warning when the test upload didn't go through. */
    private async connect(bucket: IntegrationBucket, provider: StorageProvider, access: string, secret: string, user: User, checked = false): Promise<string | null> {
        const settings = this.settings(bucket, provider, access, secret);
        const problem = checked ? null : await this.probe.check(settings);
        const pending = bucket.pending ?? {};
        const integration = await bucket.related<Integration>('integration');

        const destination = new BackupDestination({
            name: mbSubstr((pending.name ?? '') !== '' ? String(pending.name) : provider.name(), 0, 60),
            type: 's3',
            settings,
        });
        destination.workspace_id = integration.workspace_id;
        await destination.save();
        await bucket.forceFill({ backup_destination_id: destination.id, state: IntegrationBucket.READY, error: null }).save();
        bucket.setRelation('destination', destination);

        await this.choose(
            bucket,
            (pending.machines ?? []).map((id) => Math.trunc(Number(id))),
            String(pending.schedule ?? 'daily'),
            user,
            true,
        );
        await bucket.forceFill({ pending: null }).save();

        return problem === null ? null : BackupStorage.t('The test upload didn’t go through yet: :problem Backups may fail until it does.', { problem: problem.replace(/\.+$/, '') + '.' });
    }

    private settings(bucket: IntegrationBucket, provider: StorageProvider, access: string, secret: string): S3Settings {
        return {
            endpoint: bucket.endpoint,
            region: bucket.region || 'auto',
            bucket: bucket.bucket,
            access_key: access,
            secret_key: secret,
            path_style: provider.pathStyle(),
            prefix: '',
        };
    }

    private static async machinesOf(buckets: IntegrationBucket[]): Promise<Machine[]> {
        const destinations = buckets.map((b) => b.backup_destination_id).filter((id): id is number => id !== null && id !== 0);

        return destinations.length === 0 ? [] : Machine.query().whereIn('backup_destination_id', destinations).orderBy('name').get();
    }

    private static free(name: string, taken: string[]): string {
        let candidate = name;
        for (let n = 2; taken.includes(candidate); n++) {
            candidate = name.slice(0, 60) + '-' + n;
        }

        return candidate;
    }

    private static t(text: string, replace: Replace = {}): string {
        return __(text, replace);
    }
}
