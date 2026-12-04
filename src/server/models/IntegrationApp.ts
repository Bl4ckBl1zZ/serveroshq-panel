/**
 * App\Models\IntegrationApp (app/Models/IntegrationApp.php), table `integration_apps`.
 *
 * An app tied to something in a connected account, like the Sentry project
 * its errors go to.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { Machine } from './Machine';

export interface IntegrationAppAttributes {
    id: number;
    integration_id: number;
    machine_id: number;
    /** the app's name */
    service: string;
    /** what it's tied to, never secrets */
    settings: Record<string, unknown> | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface IntegrationApp extends IntegrationAppAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class IntegrationApp extends Model {
    static override table = 'integration_apps';
    static override phpClass = 'App\\Models\\IntegrationApp';
    static override guarded = [];
    static override casts = {
        settings: 'array',
    } as const;

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    setting(key: string): string | null {
        const value = this.settings?.[key] ?? null;
        if (typeof value === 'boolean') return value ? '1' : '';
        return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
    }
}
