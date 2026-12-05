/**
 * App\Models\ExternalService, table `external_services`: something a workspace uses that
 * doesn't run on one of its machines (a managed database, object storage, an email API).
 * New in the port, not from the Laravel app.
 *
 * Where its status comes from is worked out, never stored: an integration account makes it
 * `integrated`, a monitor `monitored`, neither a `placeholder` that is only drawn.
 */
import type { Carbon } from "@/server/laravel/carbon";
import { Model } from "@/server/orm/Model";
import type { BelongsTo, HasMany } from "@/server/orm/relations";
import { ExternalServiceLink } from "./ExternalServiceLink";
import { Integration } from "./Integration";
import { Monitor } from "./Monitor";
import { publicStorageUrl } from "./seams";
import { Workspace } from "./Workspace";

export type ExternalServiceSource = "placeholder" | "monitored" | "integrated";

export interface ExternalServiceAttributes {
    id: number;
    workspace_id: number;
    name: string;
    kind: string;
    provider: string | null;
    logo: string | null;
    icon_path: string | null;
    url: string | null;
    notes: string | null;
    monitor_id: number | null;
    integration_id: number | null;
    resource: string | null;
    created_by: number | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ExternalService extends ExternalServiceAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ExternalService extends Model {
    static override table = "external_services";
    static override phpClass = "App\\Models\\ExternalService";
    static override guarded = ["id"];

    /** What it is, as the add dialog and MCP offer it. */
    static readonly KINDS = [
        "database",
        "storage",
        "cache",
        "queue",
        "email",
        "cdn",
        "auth",
        "api",
        "other",
    ] as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, "workspace_id", "id");
    }

    monitor(): BelongsTo<Monitor> {
        return this.belongsTo(Monitor, "monitor_id", "id");
    }

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, "integration_id", "id");
    }

    links(): HasMany<ExternalServiceLink> {
        return this.hasMany(ExternalServiceLink, "external_service_id", "id");
    }

    source(): ExternalServiceSource {
        if (this.integration_id !== null && this.integration_id !== undefined)
            return "integrated";
        if (this.monitor_id !== null && this.monitor_id !== undefined)
            return "monitored";

        return "placeholder";
    }

    iconUrl(): string | null {
        return this.icon_path === null || this.icon_path === undefined
            ? null
            : publicStorageUrl(this.icon_path);
    }
}
