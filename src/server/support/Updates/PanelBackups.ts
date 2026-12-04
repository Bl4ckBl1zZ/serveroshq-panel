/**
 * App\Support\Updates\PanelBackups (app/Support/Updates/PanelBackups.php): when the server
 * backs the install up, and how many backups it keeps. The panel only keeps the choice
 * (in install_identity): serveros-panel on the server reads it with panel:backup-schedule
 * and writes its cron from it.
 */
import { db } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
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

    async save(settings: { frequency: string; time: string; weekday?: number | null; keep: number }): Promise<void> {
        const exists = await db().selectFrom('install_identity').select('id').where('id', '=', 1).executeTakeFirst();
        if (exists === undefined) {
            await db()
                .insertInto('install_identity')
                .values({ id: 1, install_id: Str.uuid(), created_at: now().toDateTimeString() } as never)
                .execute()
                .catch(() => undefined);
        }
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

    async props(): Promise<BackupSettings & { updater: boolean }> {
        return { ...(await PanelBackups.settings()), updater: await PanelUpdates.updaterSeen() };
    },
};
