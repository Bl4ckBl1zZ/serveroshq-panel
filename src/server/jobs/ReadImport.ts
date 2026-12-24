/**
 * App\Jobs\ReadImport (app/Jobs/ReadImport.php): reads what an import was given (a Dokploy
 * or Coolify address and key, or a Dokploy export file and its passphrase) into its snapshot.
 * Opening an export takes scrypt, and an API with many services takes a request each, so it runs
 * here rather than in the request.
 */
import { now } from '@/server/laravel/clock';
import { phpJsonEncode } from '@/server/httpClient';
import { __ } from '@/server/laravel/translator';
import { Log } from '@/server/log';
import { Import } from '@/server/models/Import';
import { Job } from '@/server/queue/Job';
import { CoolifyApi } from '@/server/support/Imports/Coolify/CoolifyApi';
import { DokployApi } from '@/server/support/Imports/Dokploy/DokployApi';
import { DokployBundle } from '@/server/support/Imports/Dokploy/DokployBundle';
import { DokploySnapshot, type Snapshot } from '@/server/support/Imports/Dokploy/DokploySnapshot';
import { ImportFailed } from '@/server/support/Imports/ImportFailed';
import { Platform } from '@/server/support/Imports/Platform';
import { mbSubstr } from '@/server/support/Integrations/php';

const t = (text: string): string => __(text);

export class ReadImport extends Job {
    static override phpClass = 'App\\Jobs\\ReadImport';

    override tries: number | null = 1;

    override timeout: number | null = 300;

    constructor(public importId: number) {
        super();
    }

    override async handle(): Promise<void> {
        const record = await Import.query().find(this.importId);
        if (record === null || record.status !== Import.READING) return;
        const credentials = (record.credentials ?? {}) as Record<string, unknown>;
        const coolify = record.platform === Platform.COOLIFY;

        try {
            let snapshot: Snapshot;
            if (coolify && record.source === 'api') {
                snapshot = await new CoolifyApi(String(credentials.url ?? ''), String(credentials.key ?? '')).read();
            } else if (!coolify && record.source === 'api') {
                snapshot = await new DokployApi(String(credentials.url ?? ''), String(credentials.key ?? '')).read();
            } else if (!coolify && record.source === 'file') {
                snapshot = await ReadImport.fromFile(String(credentials.bundle ?? ''), String(credentials.passphrase ?? ''));
            } else {
                throw new ImportFailed('Unknown import source.');
            }
            // Kept, and decrypted on every look at it, so it has to stay a reasonable size.
            if (Buffer.byteLength(phpJsonEncode(snapshot)) > DokploySnapshot.MAX_BYTES) {
                throw new ImportFailed(
                    coolify
                        ? t('That’s more than ServerOS keeps in one import. Make a token in Coolify for a team with fewer projects and import with that.')
                        : t('That’s more than ServerOS keeps in one import. Export one project from Dokploy and import the file instead.'),
                );
            }
            // A new export of the same project, not another one in its place.
            const previous = record.snapshot as Snapshot | null;
            const before = (previous?.projects ?? []).map((project) => project.id);
            const after = new Set(snapshot.projects.map((project) => project.id));
            if (record.source === 'file' && before.length > 0 && !before.some((id) => after.has(id))) {
                throw new ImportFailed(t('That export is of another project. Export the same project from Dokploy, then read it again.'), 'file');
            }
            if (DokploySnapshot.count(snapshot) === 0) {
                throw new ImportFailed(
                    coolify
                        ? t('Coolify has no apps, databases or services to import there. Check the token is for the team that has them.')
                        : t('Dokploy has no services to import there. Add the key of an owner or admin, who sees every project.'),
                    record.source === 'api' ? 'api_key' : null,
                );
            }
            await record
                .forceFill({
                    status: Import.READY,
                    snapshot,
                    version: snapshot.version === null ? null : mbSubstr(snapshot.version, 0, 40),
                    error: null,
                    error_field: null,
                    read_at: now(),
                    // Not kept once it's read: nothing reads it again, so a key or a passphrase would only sit there.
                    credentials: null,
                })
                .save();
        } catch (e) {
            if (e instanceof ImportFailed) {
                await ReadImport.stop(record, e.message, e.field);
                return;
            }
            Log.warning('Reading an import failed', { import: record.id, error: e instanceof Error ? e.message : String(e) });
            await ReadImport.stop(record, t('Something went wrong reading it. Try again, and if it keeps happening, let us know.'));
        }
    }

    override async failed(): Promise<void> {
        // Only once its time is up: a second delivery of a read that's still running fails too,
        // and mustn't mark it failed under the first.
        const record = await Import.query()
            .whereKey(this.importId)
            .where('status', Import.READING)
            .where('updated_at', '<', now().subSeconds(this.timeout ?? 300))
            .first();
        if (record !== null) {
            await ReadImport.stop(record, t('Reading it took too long. Try again.'));
        }
    }

    /**
     * A read that didn't finish. One read before keeps what it read then, so what moved from it
     * still has where it came from: only the new read is lost, and it says why.
     */
    static async stop(record: Import, error: string, field: string | null = null): Promise<void> {
        const set = { error, error_field: field, credentials: null, updated_at: now() };
        // Only a read still underway: one that finished meanwhile keeps what it found.
        const reading = () => Import.query().whereKey(record.id).where('status', Import.READING);
        await reading()
            .whereNull('snapshot')
            .update({ ...set, status: Import.FAILED });
        await reading()
            .whereNotNull('snapshot')
            .update({ ...set, status: Import.READY });
        await record.refresh();
    }

    private static async fromFile(bundle: string, passphrase: string): Promise<Snapshot> {
        const tree = await DokployBundle.open(bundle, passphrase);

        return DokploySnapshot.make([tree], [], null, tree.warnings);
    }
}
