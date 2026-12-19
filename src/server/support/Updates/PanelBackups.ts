/**
 * App\Support\Updates\PanelBackups (app/Support/Updates/PanelBackups.php): when the server
 * backs the install up, and how many backups it keeps. The panel only keeps the choice
 * (in install_identity): serveros-panel on the server reads it with panel:backup-schedule
 * and writes its cron from it.
 */
import { db } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { BackupDestination } from '@/server/models/BackupDestination';
import { PanelBackupCipher } from './PanelBackupCipher';
import { PanelUpdates } from './PanelUpdates';

export interface BackupSettings {
    frequency: 'daily' | 'weekly';
    time: string;
    weekday: number;
    keep: number;
}

const numeric = (v: unknown): boolean => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)));

export const PanelBackups = {
    TIME: '03:17',

    KEEP: 14,

    async settings(): Promise<BackupSettings> {
        const row = (await db()
            .selectFrom('install_identity')
            .select(['backup_time', 'backup_weekday', 'backup_keep'])
            .where('id', '=', 1)
            .executeTakeFirst()) as { backup_time?: unknown; backup_weekday?: unknown; backup_keep?: unknown } | undefined;
        const time = typeof row?.backup_time === 'string' && /^([01]\d|2[0-3]):[0-5]\d\n?$/.test(row.backup_time) ? row.backup_time : PanelBackups.TIME;
        const weekday = numeric(row?.backup_weekday) ? Math.trunc(Number(row!.backup_weekday)) : null;
        const keep = numeric(row?.backup_keep) ? Math.trunc(Number(row!.backup_keep)) : PanelBackups.KEEP;

        return {
            frequency: weekday === null ? 'daily' : 'weekly',
            time,
            weekday: weekday ?? 0,
            keep: Math.max(1, Math.min(365, keep)),
        };
    },

    async ensureRow() {
        const exists = await db().selectFrom('install_identity').select('id').where('id', '=', 1).executeTakeFirst();
        if (exists === undefined) {
            await db()
                .insertInto('install_identity')
                .values({ id: 1, install_id: Str.uuid(), created_at: now().toDateTimeString() } as never)
                .execute()
                .catch(() => undefined);
        }
    },

    async save(settings: { frequency: string; time: string; weekday?: number | null; keep: number }): Promise<void> {
        await PanelBackups.ensureRow();
        await db()
            .updateTable('install_identity')
            .set({
                backup_time: settings.time,
                backup_weekday: settings.frequency === 'weekly' ? Math.trunc(Number(settings.weekday ?? 0)) : null,
                backup_keep: settings.keep,
            } as never)
            .where('id', '=', 1)
            .execute();
    },

    /** What serveros-panel reads: "minute hour weekday keep", the weekday a cron field. */
    async forServer(): Promise<string> {
        const settings = await PanelBackups.settings();
        const [hour, minute] = settings.time.split(':').map((part) => Math.trunc(Number(part)) || 0);

        return `${minute} ${hour} ${settings.frequency === 'weekly' ? String(settings.weekday) : '*'} ${settings.keep}`;
    },

    async offsite() {
        const row = await db().selectFrom('install_identity').selectAll().where('id', '=', 1).executeTakeFirst();
        const chosen = row?.backup_destination_id ?? null;
        let destination: BackupDestination | null = null;
        if (chosen !== null) {
            const first = db().selectFrom('users').select((eb) => eb.fn.min('id').as('first'));
            const allowed = await db().selectFrom('backup_destinations as d')
                .innerJoin('workspaces as w', 'w.id', 'd.workspace_id')
                .innerJoin('users as u', 'u.id', 'w.owner_id')
                .where('d.id', '=', chosen).where('d.type', '=', 's3')
                .where((eb) => eb.or([eb('u.is_admin', '=', true), eb('u.id', '=', first)]))
                .select('d.workspace_id').executeTakeFirst();
            if (allowed) destination = await BackupDestination.query().where('workspace_id', allowed.workspace_id).where('type', 's3').find(chosen);
        }
        return {
            destination, chosen, missing: chosen !== null && !destination,
            keep: Math.max(1, Math.min(365, Number(row?.backup_offsite_keep ?? PanelBackups.KEEP))),
            public_key: row?.backup_public_key || null,
            pending_key: row?.backup_public_key_pending || null,
            since: row?.backup_offsite_since ?? null,
            sent_at: row?.backup_offsite_at ?? null,
            failed_at: row?.backup_offsite_failed_at ?? null,
            error: row?.backup_offsite_error || null,
        };
    },

    async savePendingKey(value: string) {
        await PanelBackups.ensureRow();
        await db().updateTable('install_identity').set({ backup_public_key_pending: value }).where('id', '=', 1).execute();
    },

    async confirmKey(value: string) {
        const result = await db().updateTable('install_identity')
            .set({ backup_public_key: value, backup_public_key_pending: null })
            .where('id', '=', 1).where('backup_public_key_pending', '=', value).executeTakeFirst();
        return result.numUpdatedRows === 1n;
    },

    async props() {
        const offsite = await PanelBackups.offsite();
        function fingerprint(value: string | null) {
            try {
                return value ? PanelBackupCipher.fingerprint(value) : null;
            } catch {
                return null;
            }
        }
        return {
            ...(await PanelBackups.settings()),
            updater: await PanelUpdates.updaterSeen(),
            offsite: { key: fingerprint(offsite.public_key), pendingKey: fingerprint(offsite.pending_key) },
        };
    },
};
