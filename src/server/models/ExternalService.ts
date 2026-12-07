/**
 * App\Models\ExternalService, table `external_services`: something a workspace uses that
 * doesn't run on one of its machines (a managed database, object storage, an email API).
 * New in the port, not from the Laravel app.
 *
 * Where its status comes from is worked out, never stored: an integration account makes it
 * `integrated`, a monitor `monitored`, neither a `placeholder` that is only drawn.
 *
 * How to sign in to it depends on the kind (loginKind()): a database, cache, queue or CDN keeps
 * a host, port, username and password, storage an access key and secret key. The password and
 * the secret key are encrypted and never leave the server.
 */
import type { Carbon } from "@/server/laravel/carbon";
import { Model } from "@/server/orm/Model";
import type { BelongsTo, HasMany, HasOne } from "@/server/orm/relations";
import { ExternalServiceLink } from "./ExternalServiceLink";
import { Integration } from "./Integration";
import { Monitor } from "./Monitor";
import { RailwayService } from "./RailwayService";
import { publicStorageUrl } from "./seams";
import { ServiceGroup } from "./ServiceGroup";
import { Workspace } from "./Workspace";

export type ExternalServiceSource = "placeholder" | "monitored" | "integrated";

/** `server`: host, port, username and password. `keys`: access key and secret key. */
export type ExternalLoginKind = "server" | "keys";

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
    host: string | null;
    port: number | null;
    username: string | null;
    password: string | null;
    access_key: string | null;
    secret_key: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ExternalService extends ExternalServiceAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ExternalService extends Model {
    static override table = "external_services";
    static override phpClass = "App\\Models\\ExternalService";
    static override guarded = ["id"];
    static override hidden = [
        "username",
        "password",
        "access_key",
        "secret_key",
    ];
    static override casts = {
        password: "encrypted",
        secret_key: "encrypted",
    } as const;

    /**
     * Every kind a service can have. `app` is a web app or worker; only a Railway import makes
     * one (as it makes a cache, queue or storage), since the panel can read Railway's. The rest
     * are kept for services added before ADDABLE_KINDS.
     */
    static readonly KINDS = [
        "database",
        "storage",
        "cache",
        "queue",
        "email",
        "cdn",
        "auth",
        "api",
        "app",
        "other",
    ] as const;

    /**
     * The kinds the add dialog and MCP offer: the ones the panel can do something with given
     * an address and a sign-in. An email, auth, cache or queue service added by hand gave
     * nothing back, so those can't be added any more.
     */
    static readonly ADDABLE_KINDS = ["database", "storage", "api"] as const;

    /**
     * The kinds a service may be saved with: ADDABLE_KINDS, and its own kind when it already
     * has another (a Railway import, or one added before), so editing it keeps working.
     */
    static kindsFor(service: ExternalService | null): string[] {
        const kinds: string[] = [...ExternalService.ADDABLE_KINDS];
        if (service !== null && !kinds.includes(service.kind))
            kinds.push(service.kind);

        return kinds;
    }

    /** The kinds signed in to with a host, port, username and password. */
    static readonly SERVER_KINDS = ["database", "cache", "queue", "cdn"];

    /** The kinds signed in to with an access key and secret key. */
    static readonly KEY_KINDS = ["storage"];

    /** How a kind is signed in to, or null when the form doesn't ask. */
    static loginKind(kind: string): ExternalLoginKind | null {
        if (ExternalService.SERVER_KINDS.includes(kind)) return "server";
        if (ExternalService.KEY_KINDS.includes(kind)) return "keys";

        return null;
    }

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

    protected static override booted(): void {
        // It leaves the workspace's service groups.
        this.deleted(async (service: ExternalService) => {
            const ref = ServiceGroup.externalRef(service.id);
            await ServiceGroup.forget(service.workspace_id, (member) => member === ref);
        });
    }

    /** Railway's ids for it and what Railway last said, when it was imported from Railway. */
    railway(): HasOne<RailwayService> {
        return this.hasOne(RailwayService, "external_service_id", "id");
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
