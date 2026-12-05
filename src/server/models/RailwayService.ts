/**
 * App\Models\RailwayService, table `railway_services`: a service a workspace imported from its
 * Railway integration, in one environment of one project. It shows as an external service
 * (externalService()); this keeps Railway's ids for it and what the panel last learned from
 * Railway. New in the port, not from the Laravel app.
 *
 * `details` is what Railway said at the last sync (status, deployment, source, region,
 * replicas, domains, volumes, limits), `metrics` the latest CPU, memory, disk and network
 * snapshot, and `cost` the current billing period.
 */
import type { Carbon } from "@/server/laravel/carbon";
import { Model } from "@/server/orm/Model";
import type { BelongsTo } from "@/server/orm/relations";
import { ExternalService } from "./ExternalService";
import { Integration } from "./Integration";
import { Workspace } from "./Workspace";

export interface RailwayServiceAttributes {
    id: number;
    workspace_id: number;
    integration_id: number;
    external_service_id: number;
    /** Railway's workspace (team) id, when the token sees more than one */
    railway_workspace_id: string | null;
    project_id: string;
    project_name: string;
    environment_id: string;
    environment_name: string;
    service_id: string;
    service_name: string;
    /** what Railway said at the last sync; `status` is up, down, pending, paused or unknown */
    details: Record<string, unknown> | null;
    /** the latest CPU, memory, disk and network snapshot */
    metrics: Record<string, unknown> | null;
    /** this billing period */
    cost: Record<string, unknown> | null;
    /** why the last sync failed, or null */
    sync_error: string | null;
    synced_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface RailwayService extends RailwayServiceAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class RailwayService extends Model {
    static override table = "railway_services";
    static override phpClass = "App\\Models\\RailwayService";
    static override guarded = ["id"];
    static override casts = {
        details: "array",
        metrics: "array",
        cost: "array",
        synced_at: "datetime",
    } as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, "workspace_id", "id");
    }

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, "integration_id", "id");
    }

    externalService(): BelongsTo<ExternalService> {
        return this.belongsTo(ExternalService, "external_service_id", "id");
    }
}
