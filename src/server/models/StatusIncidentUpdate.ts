/**
 * App\Models\StatusIncidentUpdate (app/Models/StatusIncidentUpdate.php), table `status_incident_updates`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { StatusIncident } from './StatusIncident';

export interface StatusIncidentUpdateAttributes {
    id: number;
    status_incident_id: number;
    state: string;
    message: string;
    user_id: number | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface StatusIncidentUpdate extends StatusIncidentUpdateAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class StatusIncidentUpdate extends Model {
    static override table = 'status_incident_updates';
    static override phpClass = 'App\\Models\\StatusIncidentUpdate';
    static override guarded = ['id'];

    incident(): BelongsTo<StatusIncident> {
        return this.belongsTo(StatusIncident, 'status_incident_id', 'id');
    }
}
