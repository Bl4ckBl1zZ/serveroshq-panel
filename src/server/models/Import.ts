/**
 * App\Models\Import (app/Models/Import.php), table `imports`.
 *
 * Another platform's setup, read in to move into ServerOS: Dokploy,
 * through its API or a project it exported, or Coolify, through its API. What was read is kept
 * encrypted, since it holds the apps' env and database passwords, and only
 * a preview of it is ever shown.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { ImportItem } from './ImportItem';
import { Machine } from './Machine';
import { User } from './User';
import { Workspace } from './Workspace';

export interface ImportAttributes {
    id: number;
    workspace_id: number;
    /** who started it */
    user_id: number | null;
    /** the machine the services move to */
    machine_id: number | null;
    /** dokploy or coolify (Platform.ALL) */
    platform: string;
    /** api or file */
    source: string;
    /** the address it was read from, or the file's name */
    label: string;
    /** reading, ready or failed */
    status: string;
    /** why reading it failed, or (error_field move) why the last move stopped */
    error: string | null;
    /** the form field to fix (url, api_key, file, passphrase), or move */
    error_field: string | null;
    /** the platform's version, when it said */
    version: string | null;
    /** what reading it needs, dropped once it's read */
    credentials: { url?: string; key?: string; bundle?: string; passphrase?: string } | null;
    snapshot: Record<string, unknown> | null;
    read_at: Carbon | null;
    /** when moving its services last started */
    moved_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Import extends ImportAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Import extends Model {
    static override table = 'imports';
    static override phpClass = 'App\\Models\\Import';
    static override guarded = ['id'];
    static override hidden = ['credentials', 'snapshot'];
    static override casts = {
        credentials: 'encrypted:array',
        snapshot: 'encrypted:array',
        read_at: 'datetime',
        moved_at: 'datetime',
    } as const;

    static readonly READING = 'reading';
    static readonly READY = 'ready';
    static readonly FAILED = 'failed';

    /** error_field when error is why a move stopped before it was through, not why a read failed. */
    static readonly MOVE_FAILED = 'move';

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    items(): HasMany<ImportItem> {
        return this.hasMany(ImportItem, 'import_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }
}
