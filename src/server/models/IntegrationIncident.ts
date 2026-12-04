/**
 * App\Models\IntegrationIncident (app/Models/IntegrationIncident.php), table `integration_incidents`.
 *
 * One ongoing problem as a connected account knows it: a PagerDuty alert or
 * a Linear issue. `open_key` is the problem's key while it's open and null
 * after, so the same problem is never opened twice at once.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { Integration } from './Integration';
import { IntegrationEvent } from './IntegrationEvent';
import { MonitorIncident } from './MonitorIncident';

export interface IntegrationIncidentAttributes {
    id: number;
    integration_id: number;
    /** monitor:12, machine:4 or cve:CVE-2026-1234 */
    key: string;
    open_key: string | null;
    /** monitor, machine or cve */
    kind: string;
    monitor_incident_id: number | null;
    machine_id: number | null;
    title: string;
    /** the provider's id, like a Linear issue's */
    external_id: string | null;
    /** what people call it there, like ENG-123 */
    external_key: string | null;
    external_url: string | null;
    opened_at: Carbon;
    resolved_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface IntegrationIncident extends IntegrationIncidentAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class IntegrationIncident extends Model {
    static override table = 'integration_incidents';
    static override phpClass = 'App\\Models\\IntegrationIncident';
    static override guarded = [];
    static override casts = {
        opened_at: 'datetime',
        resolved_at: 'datetime',
    } as const;

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    monitorIncident(): BelongsTo<MonitorIncident> {
        return this.belongsTo(MonitorIncident, 'monitor_incident_id', 'id');
    }

    events(): HasMany<IntegrationEvent> {
        return this.hasMany(IntegrationEvent, 'integration_incident_id', 'id');
    }

    link(): { key: string; url: string } | null {
        return this.external_url === null ? null : { key: this.external_key ?? this.title, url: this.external_url };
    }
}
