/**
 * App\Models\BackupDestination (app/Models/BackupDestination.php), table `backup_destinations`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { Machine } from './Machine';
import { Workspace } from './Workspace';

export interface BackupDestinationAttributes {
    id: number;
    workspace_id: number;
    name: string;
    type: string;
    settings: { endpoint: string; region: string; bucket: string; access_key: string; secret_key: string; path_style: boolean; prefix: string } | null;
    machine_id: number | null;
    private_key: string | null;
    public_key: string | null;
    host_key: string | null;
    status: string;
    status_message: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface BackupDestination extends BackupDestinationAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class BackupDestination extends Model {
    static override table = 'backup_destinations';
    static override phpClass = 'App\\Models\\BackupDestination';
    static override fillable = ['name', 'type', 'settings', 'machine_id'];
    static override hidden = ['settings', 'private_key'];
    static override casts = {
        settings: 'encrypted:array',
        private_key: 'encrypted',
    } as const;

    static readonly TYPES = ['s3', 'machine'] as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    machines(): HasMany<Machine> {
        return this.hasMany(Machine, 'backup_destination_id', 'id');
    }

    async describe(): Promise<string> {
        if (this.type === 's3') {
            const settings = (this.settings ?? {}) as Record<string, unknown>;
            const prefix = settings.prefix;
            const filled = prefix !== null && prefix !== undefined && String(prefix).trim() !== '';
            return 's3://' + String(settings.bucket ?? '') + (filled ? '/' + String(prefix).replace(/^\/+|\/+$/g, '') : '');
        }
        const machine = await this.related<Machine | null>('machine');
        return machine?.name ?? 'Removed machine';
    }

    async forDaemon(): Promise<Record<string, unknown>> {
        if (this.type === 's3') {
            const s = (this.settings ?? {}) as Record<string, unknown>;
            return {
                type: 's3',
                endpoint: s.endpoint ?? '',
                region: s.region ?? '',
                bucket: s.bucket ?? '',
                access_key: s.access_key ?? '',
                secret_key: s.secret_key ?? '',
                path_style: phpBool(s.path_style ?? false),
            };
        }
        const machine = await this.related<Machine | null>('machine');
        return {
            type: 'sftp',
            host: machine?.ip_address ?? null,
            port: 22,
            user: 'serveros-backups',
            private_key: this.private_key,
            host_key: this.host_key,
        };
    }

    async toPageProps(): Promise<Record<string, unknown>> {
        const s = (this.settings ?? {}) as Record<string, unknown>;
        return {
            id: this.id,
            name: this.name,
            type: this.type,
            where: await this.describe(),
            machineId: this.machine_id,
            status: this.status,
            statusMessage: this.status_message,
            settings:
                this.type === 's3'
                    ? {
                          endpoint: s.endpoint ?? '',
                          region: s.region ?? '',
                          bucket: s.bucket ?? '',
                          prefix: s.prefix ?? '',
                          pathStyle: phpBool(s.path_style ?? false),
                          accessKey: s.access_key ?? '',
                      }
                    : null,
        };
    }
}

/** PHP (bool) cast. */
function phpBool(v: unknown): boolean {
    return !(v === false || v === null || v === undefined || v === 0 || v === '' || v === '0' || (Array.isArray(v) && v.length === 0));
}
