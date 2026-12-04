/**
 * App\Support\Imports\Imports (app/Support/Imports/Imports.php): starting an import and showing
 * one, for the import page and the MCP tools alike.
 */
import { now } from '@/server/laravel/clock';
import { Import } from '@/server/models/Import';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { mbSubstr } from '@/server/support/Integrations/php';
import type { Preview } from './Dokploy/DokployPreview';

export type ImportCredentials = { url: string; key: string } | { bundle: string; passphrase: string };

export interface ImportPresent {
    id: number;
    platform: string;
    source: string;
    label: string;
    status: string;
    error: string | null;
    errorField: string | null;
    version: string | null;
    machine: number | null;
    readAt: string | null;
    createdAt: string | null;
}

export const Imports = {
    /** How long an import is kept: what it read includes every app's secrets, and it's a step on the way to moving, not a record. */
    KEEP_DAYS: 7,

    /** How long a read may say it's reading before it counts as stopped. */
    READ_MINUTES: 10,

    /** Whether the workspace has a read underway: one at a time, since each can be large. */
    reading(workspace: Workspace): Promise<boolean> {
        return Import.query()
            .where('workspace_id', workspace.id)
            .where('status', Import.READING)
            .where('updated_at', '>=', now().subMinutes(Imports.READ_MINUTES))
            .exists();
    },

    /** Keeps what the import was given and reads it in the background. The caller records it, as the page or the MCP tool it came from. */
    async start(workspace: Workspace, user: User | null, machine: Machine | null, source: string, label: string, credentials: ImportCredentials): Promise<Import> {
        const created = await Import.query().forceCreate({
            workspace_id: workspace.id,
            user_id: user?.id ?? null,
            machine_id: machine?.id ?? null,
            platform: 'dokploy',
            source,
            label: mbSubstr(label, 0, 255),
            status: Import.READING,
            credentials,
        });
        const { ReadImport } = await import('@/server/jobs/ReadImport');
        await ReadImport.dispatch(created.id);

        return created.refresh();
    },

    /**
     * Reads an import again with what it's given anew (the key or the passphrase isn't kept once
     * it's read), keeping what it read until the new read is in.
     */
    async readAgain(record: Import, credentials: ImportCredentials): Promise<Import> {
        await record.forceFill({ status: Import.READING, credentials, error: null, error_field: null }).save();
        const { ReadImport } = await import('@/server/jobs/ReadImport');
        await ReadImport.dispatch(record.id);

        return record.refresh();
    },

    /** The workspace's recent imports, newest first. */
    async recent(workspace: Workspace): Promise<ImportPresent[]> {
        const imports = await Import.query().where('workspace_id', workspace.id).latest('id').limit(5).get();

        return imports.map((record) => Imports.present(record));
    },

    present(record: Import): ImportPresent {
        return {
            id: record.id,
            platform: record.platform,
            source: record.source,
            label: record.label,
            status: record.status,
            error: record.error,
            errorField: record.error_field,
            version: record.version,
            machine: record.machine_id,
            readAt: record.read_at?.toIso8601String() ?? null,
            createdAt: record.created_at?.toIso8601String() ?? null,
        };
    },

    /** What would move, once the import is read. */
    async preview(record: Import): Promise<Preview | null> {
        if (record.status !== Import.READY || record.snapshot === null) return null;
        const { DokployPreview } = await import('./Dokploy/DokployPreview');

        return new DokployPreview(record.snapshot, await record.related<Workspace>('workspace'), await record.related<Machine | null>('machine')).build();
    },
};
