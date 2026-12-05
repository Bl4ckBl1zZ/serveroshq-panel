/**
 * App\Models\ExternalServiceLink, table `external_service_links`: a service on a machine that
 * uses an external service. `service` is the service's ServiceLabels.identity() (`app:shop`,
 * `container:redis`, `systemd:nginx.service`), so the link survives the container being made
 * again. Links are set by hand; nothing guesses them.
 */
import type { Carbon } from "@/server/laravel/carbon";
import { Model } from "@/server/orm/Model";
import type { BelongsTo } from "@/server/orm/relations";
import { ExternalService } from "./ExternalService";
import { Machine } from "./Machine";

export interface ExternalServiceLinkAttributes {
    id: number;
    external_service_id: number;
    machine_id: number;
    service: string;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ExternalServiceLink extends ExternalServiceLinkAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ExternalServiceLink extends Model {
    static override table = "external_service_links";
    static override phpClass = "App\\Models\\ExternalServiceLink";
    static override guarded = ["id"];

    externalService(): BelongsTo<ExternalService> {
        return this.belongsTo(ExternalService, "external_service_id", "id");
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, "machine_id", "id");
    }
}
