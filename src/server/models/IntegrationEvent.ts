/**
 * App\Models\IntegrationEvent (app/Models/IntegrationEvent.php), table `integration_events`.
 *
 * Something ServerOS sent, or is sending, to a connected account: a page, an
 * issue, a comment, a release. Kept so the account page can show what went
 * out and what didn't, and so failures are tried again.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { IntegrationIncident } from './IntegrationIncident';

export interface IntegrationEventAttributes {
    id: number;
    integration_id: number;
    integration_incident_id: number | null;
    /** open, update, resolve, test, release or rollback */
    action: string;
    subject: string;
    /** what to send, never secrets */
    payload: Record<string, unknown> | null;
    /** queued, sending, retrying, sent, skipped or failed */
    state: string;
    attempts: number;
    error: string | null;
    result: Record<string, unknown> | null;
    next_attempt_at: Carbon | null;
    sent_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface IntegrationEvent extends IntegrationEventAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class IntegrationEvent extends Model {
    static override table = 'integration_events';
    static override phpClass = 'App\\Models\\IntegrationEvent';
    static override guarded = [];
    static override casts = {
        payload: 'array',
        result: 'array',
        next_attempt_at: 'datetime',
        sent_at: 'datetime',
    } as const;

    static readonly PENDING = ['queued', 'sending', 'retrying'] as const;

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    incident(): BelongsTo<IntegrationIncident> {
        return this.belongsTo(IntegrationIncident, 'integration_incident_id', 'id');
    }

    input(key: string): string | null {
        const value = this.payload?.[key] ?? null;
        if (typeof value === 'boolean') return value ? '1' : '';
        return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
    }
}
