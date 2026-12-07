/**
 * External services: what a workspace uses that doesn't run on one of its machines, the rows
 * the Services pages, the detail page and MCP show, and the services on a machine that can
 * use one.
 *
 *   await ExternalServices.rows(workspace)            // every one, with its links
 *   await ExternalServices.forMachine(machine)        // the ones this machine's services use
 *   await ExternalServices.linkable(machine)          // services on it that can be linked
 *   ExternalServices.rules(workspace, service)        // validation for the add and edit forms
 *   ExternalServices.logins(data, service)            // the sign-in columns the form's kind keeps
 */
import { Rule } from "@/server/laravel/validation";
import { ExternalService } from "@/server/models/ExternalService";
import { ExternalServiceLink } from "@/server/models/ExternalServiceLink";
import { Machine } from "@/server/models/Machine";
import type { Monitor } from "@/server/models/Monitor";
import type { RailwayService } from "@/server/models/RailwayService";
import type { Workspace } from "@/server/models/Workspace";
import { Storage } from "@/server/storage";
import { WorkspaceExport } from "@/server/support/Code/WorkspaceExport";
import { ServiceLabels } from "@/server/support/Deploys/ServiceLabels";
import { finite } from "@/server/support/Integrations/Railway/read";

/**
 * up, down, pending and paused come from a monitor, or from Railway for a service imported from
 * it; unknown is a service nothing checks.
 */
export type ExternalStatus = "unknown" | "up" | "down" | "pending" | "paused";

const STATUSES: readonly string[] = [
    "unknown",
    "up",
    "down",
    "pending",
    "paused",
];

/** A service on a machine that can use an external service. */
export interface LinkableService {
    /** ServiceLabels.identity(): what a link keeps. */
    id: string;
    name: string;
    /** The key its own page is found by (`app:shop`, or the inventory key). */
    key: string;
    logo: string | null;
    iconUrl: string | null;
}

export interface LinkRow {
    id: number;
    machine: { id: number; name: string };
    service: string;
    name: string;
    /** Whether the machine still runs it: a link to a service that went stays, and shows as gone. */
    present: boolean;
    href: string | null;
}

/**
 * A service imported from Railway, as the last sync saw it: the newest CPU and memory reading
 * (nulls when Railway had none) and what it has cost this billing period at Railway's list
 * prices.
 */
interface ExternalRailway {
    /** vCPUs in use, and the most it can use. */
    cpu: number | null;
    cpuLimit: number | null;
    memoryBytes: number | null;
    memoryLimitBytes: number | null;
    /** Dollars. */
    cost: number | null;
    /** When the reading was taken. */
    at: string | null;
    project: string;
    environment: string;
}

export interface ExternalRow {
    id: number;
    name: string;
    kind: string;
    provider: string | null;
    logo: string | null;
    iconUrl: string | null;
    url: string | null;
    host: string | null;
    port: number | null;
    notes: string | null;
    source: string;
    status: ExternalStatus;
    href: string;
    links: LinkRow[];
    /** Only for a service imported from Railway. */
    railway: ExternalRailway | null;
}

/**
 * What the edit dialog shows of how to sign in, for people who can change it. Secrets only
 * say whether one is saved.
 */
export interface ExternalLogin {
    username: string | null;
    accessKey: string | null;
    password: boolean;
    secretKey: boolean;
}

/** A host, host:port, or an address with a scheme. Only shown, never fetched by the panel. */
const ADDRESS =
    /^(?:[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+|[A-Za-z0-9.-]+(?::\d{1,5})?)$/;

/** A host name, an IPv4 address or an IPv6 address (two colons or more): no scheme, no port. */
const HOST =
    /^(?:[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?\.?|[0-9A-Fa-f]*:[0-9A-Fa-f]*:[0-9A-Fa-f:.]*)$/;

const LOGO = /^[a-z0-9][a-z0-9.+-]*$/;

/** A form value, trimmed, with a blank as null. */
function text(data: Record<string, unknown>, key: string): string | null {
    const value = data[key];
    if (value === null || value === undefined) return null;
    const trimmed = String(value).trim();

    return trimmed === "" ? null : trimmed;
}

export const ExternalServices = {
    KINDS: ExternalService.KINDS,

    rules(
        workspace: Workspace,
        service: ExternalService | null = null,
    ): Record<string, unknown[]> {
        const unique = Rule.unique("external_services", "name").where(
            "workspace_id",
            workspace.id,
        );

        return {
            name: [
                "required",
                "string",
                "max:80",
                service === null ? unique : unique.ignore(service.id),
            ],
            kind: [
                "required",
                "string",
                Rule.in(ExternalService.kindsFor(service)),
            ],
            provider: ["nullable", "string", "max:80"],
            logo: ["nullable", "string", "max:60", `regex:${LOGO.toString()}`],
            url: [
                "nullable",
                "string",
                "max:2048",
                `regex:${ADDRESS.toString()}`,
            ],
            notes: ["nullable", "string", "max:2000"],
        };
    },

    /**
     * Validation for how to sign in, which only the add and edit forms send. A field the kind
     * doesn't show is left out, so a value left behind in it can't fail the form.
     */
    loginRules(): Record<string, unknown[]> {
        const server = `exclude_unless:kind,${ExternalService.SERVER_KINDS.join(",")}`;
        const keys = `exclude_unless:kind,${ExternalService.KEY_KINDS.join(",")}`;

        return {
            host: [
                server,
                "nullable",
                "string",
                "max:253",
                `regex:${HOST.toString()}`,
            ],
            port: [server, "nullable", "integer", "numeric", "between:1,65535"],
            username: [server, "nullable", "string", "max:255"],
            password: [server, "nullable", "string", "max:1000"],
            clear_password: [server, "nullable", "boolean"],
            access_key: [keys, "nullable", "string", "max:255"],
            secret_key: [keys, "nullable", "string", "max:1000"],
            clear_secret_key: [keys, "nullable", "boolean"],
        };
    },

    messages(): Record<string, string> {
        return {
            "name.unique": "Another external service is already called that.",
            "kind.in": "Add a database, storage or an API.",
            "url.regex":
                "Use an address like https://example.com or a host like db.example.com:5432.",
            "host.regex":
                "Use an IP address or a host name, like 10.0.0.5 or db.example.com, and put the port in its own field.",
            "port.integer": "Use a port from 1 to 65535.",
            "port.numeric": "Use a port from 1 to 65535.",
            "port.between": "Use a port from 1 to 65535.",
            "logo.regex": "Pick a logo from the list.",
        };
    },

    /**
     * The sign-in columns to save for the form's kind (ExternalService.loginKind()); the
     * columns the kind doesn't use are cleared. The form sends every field it shows, so a
     * missing one is cleared too, except the password and secret key: left blank (or only
     * spaces), the saved one is kept unless clear_password or clear_secret_key asks to
     * remove it.
     */
    logins(
        data: Record<string, unknown>,
        service: ExternalService | null = null,
    ): Record<string, string | number | null> {
        const secret = (key: string): string | null => {
            const value = data[key];

            return value === null ||
                value === undefined ||
                String(value).trim() === ""
                ? null
                : String(value);
        };
        const asked = (key: string): boolean =>
            [true, 1, "1"].includes(data[key] as never);
        const kind = ExternalService.loginKind(String(data.kind ?? ""));
        const port = text(data, "port");
        const out: Record<string, string | number | null> = {
            host: null,
            port: null,
            username: null,
            password: null,
            access_key: null,
            secret_key: null,
        };

        if (kind === "server") {
            out.host = text(data, "host");
            out.port = port === null ? null : Number(port);
            out.username = text(data, "username");
            out.password = secret("password");
            if (
                out.password === null &&
                service !== null &&
                !asked("clear_password")
            )
                delete out.password;
        }
        if (kind === "keys") {
            out.access_key = text(data, "access_key");
            out.secret_key = secret("secret_key");
            if (
                out.secret_key === null &&
                service !== null &&
                !asked("clear_secret_key")
            )
                delete out.secret_key;
        }

        return out;
    },

    /** Whether anything about signing in to it is saved. */
    hasLogin(service: ExternalService): boolean {
        const raw = service.getAttributes();

        return [
            "host",
            "port",
            "username",
            "password",
            "access_key",
            "secret_key",
        ].some((column) => (raw[column] ?? null) !== null);
    },

    /**
     * The saved sign-in, for a change that doesn't send one (MCP): kept where the kind still
     * asks for it.
     */
    keptLogins(
        kind: string,
        service: ExternalService,
    ): Record<string, string | number | null> {
        return ExternalServices.logins(
            {
                kind,
                host: service.host,
                port: service.port,
                username: service.username,
                access_key: service.access_key,
            },
            service,
        );
    },

    /** What the edit dialog shows of how to sign in (ExternalLogin). */
    login(service: ExternalService): ExternalLogin {
        // The stored values, so a secret is never decrypted only to say it is there.
        const raw = service.getAttributes();

        return {
            username: service.username ?? null,
            accessKey: service.access_key ?? null,
            password: (raw.password ?? null) !== null,
            secretKey: (raw.secret_key ?? null) !== null,
        };
    },

    /** The form's values, trimmed, with blanks as null. */
    attributes(data: Record<string, unknown>): Record<string, string | null> {
        return {
            name: String(data.name ?? "").trim(),
            kind: String(data.kind ?? ""),
            provider: text(data, "provider"),
            logo: text(data, "logo"),
            url: text(data, "url"),
            notes: text(data, "notes"),
        };
    },

    /**
     * A monitor's status when one is attached, else what the last Railway sync wrote for a
     * service imported from Railway (`details.status`), else unknown.
     */
    async status(service: ExternalService): Promise<ExternalStatus> {
        if (service.monitor_id !== null && service.monitor_id !== undefined) {
            const monitor = await service.related<Monitor | null>("monitor");
            if (monitor !== null)
                return monitor.paused
                    ? "paused"
                    : ((monitor.status as ExternalStatus | null) ?? "pending");
        }
        const railway = await service.related<RailwayService | null>("railway");
        const status = railway?.details?.status;
        if (typeof status === "string" && STATUSES.includes(status))
            return status as ExternalStatus;

        return "unknown";
    },

    /** Deletes it and its icon. Its links and its Railway row go with it (they cascade). */
    async remove(service: ExternalService): Promise<void> {
        if (service.icon_path !== null && service.icon_path !== undefined)
            await Storage.disk("public").delete(service.icon_path);
        await service.delete();
    },

    /** Services on the machine that can be linked, by name. */
    async linkable(machine: Machine): Promise<LinkableService[]> {
        const found = new Map<string, LinkableService>();
        for (const service of await WorkspaceExport.services(machine)) {
            const id = ServiceLabels.identity(service);
            if (found.has(id)) continue;
            const app = typeof service.app === "string" ? service.app : null;
            const details = (service.details ?? {}) as Record<string, unknown>;
            found.set(id, {
                id,
                name: ServiceLabels.display(machine, service),
                key: app !== null ? `app:${app}` : String(service.key),
                logo:
                    typeof details.image === "string" && details.image !== ""
                        ? details.image
                        : ServiceLabels.display(machine, service),
                iconUrl: typeof service.icon === "string" ? service.icon : null,
            });
        }

        return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
    },

    /**
     * What the Services list shows of a service imported from Railway (ExternalRailway). Memory
     * comes in Railway's GB and is counted in units of 1024³ bytes, so the panel's sizes read
     * as Railway's own.
     */
    railwayUsage(railway: RailwayService): ExternalRailway {
        const metrics = railway.metrics ?? {};
        const bytes = (gb: unknown): number | null => {
            const value = finite(gb);

            return value === null ? null : Math.round(value * 1024 ** 3);
        };

        return {
            cpu: finite(metrics.cpu),
            cpuLimit: finite(metrics.cpuLimit),
            memoryBytes: bytes(metrics.memoryGb),
            memoryLimitBytes: bytes(metrics.memoryLimitGb),
            cost: finite(railway.cost?.amount),
            at: typeof metrics.at === "string" ? metrics.at : null,
            project: railway.project_name,
            environment: railway.environment_name,
        };
    },

    async row(
        service: ExternalService,
        links: LinkRow[],
    ): Promise<ExternalRow> {
        const workspace = await service.related<Workspace>("workspace");
        const status = await ExternalServices.status(service);
        const railway = await service.related<RailwayService | null>(
            "railway",
        );

        return {
            id: service.id,
            name: service.name,
            kind: service.kind,
            provider: service.provider,
            logo: service.logo,
            iconUrl: service.iconUrl(),
            url: service.url,
            host: service.host ?? null,
            port: service.port ?? null,
            notes: service.notes,
            source: service.source(),
            status,
            href: workspace.url(`/external-services/${service.id}`),
            links,
            railway:
                railway === null
                    ? null
                    : ExternalServices.railwayUsage(railway),
        };
    },

    /** Every external service in the workspace, by name, each with the services that use it. */
    async rows(workspace: Workspace): Promise<ExternalRow[]> {
        const services = await ExternalService.query()
            .where("workspace_id", workspace.id)
            .with("railway")
            .orderBy("name")
            .get();
        if (services.length === 0) return [];
        const links = await ExternalServiceLink.query()
            .whereIn(
                "external_service_id",
                services.map((s) => s.id),
            )
            .orderBy("id")
            .get();
        const rows = await ExternalServices.linkRows(workspace, links);

        return Promise.all(
            services.map((service) =>
                ExternalServices.row(service, rows.get(service.id) ?? []),
            ),
        );
    },

    async detail(service: ExternalService): Promise<ExternalRow> {
        const workspace = await service.related<Workspace>("workspace");
        const links = await ExternalServiceLink.query()
            .where("external_service_id", service.id)
            .orderBy("id")
            .get();

        return ExternalServices.row(
            service,
            (await ExternalServices.linkRows(workspace, links)).get(
                service.id,
            ) ?? [],
        );
    },

    /** The external services this machine's services use, each with only this machine's links. */
    async forMachine(machine: Machine): Promise<ExternalRow[]> {
        const links = await ExternalServiceLink.query()
            .where("machine_id", machine.id)
            .orderBy("id")
            .get();
        if (links.length === 0) return [];
        const workspace = await machine.related<Workspace>("workspace");
        const services = await ExternalService.query()
            .where("workspace_id", machine.workspace_id)
            .whereIn("id", [
                ...new Set(links.map((l) => l.external_service_id)),
            ])
            .with("railway")
            .orderBy("name")
            .get();
        const rows = await ExternalServices.linkRows(workspace, links);

        return Promise.all(
            services.map((service) =>
                ExternalServices.row(service, rows.get(service.id) ?? []),
            ),
        );
    },

    /** The workspace's external services as choices: what the link dialogs offer. */
    async options(
        workspace: Workspace,
    ): Promise<
        {
            id: number;
            name: string;
            kind: string;
            provider: string | null;
            logo: string | null;
            iconUrl: string | null;
        }[]
    > {
        return (
            await ExternalService.query()
                .where("workspace_id", workspace.id)
                .orderBy("name")
                .get()
        ).map((service) => ({
            id: service.id,
            name: service.name,
            kind: service.kind,
            provider: service.provider,
            logo: service.logo,
            iconUrl: service.iconUrl(),
        }));
    },

    /** Links as rows, grouped by external service, named after what each machine runs now. */
    async linkRows(
        workspace: Workspace,
        links: ExternalServiceLink[],
    ): Promise<Map<number, LinkRow[]>> {
        const machineIds = [...new Set(links.map((link) => link.machine_id))];
        const machines =
            machineIds.length === 0
                ? []
                : await Machine.query()
                      .where("workspace_id", workspace.id)
                      .whereIn("id", machineIds)
                      .get();
        const services = new Map<number, Map<string, LinkableService>>();
        for (const machine of machines)
            services.set(
                machine.id,
                new Map(
                    (await ExternalServices.linkable(machine)).map((s) => [
                        s.id,
                        s,
                    ]),
                ),
            );
        const byId = new Map(machines.map((m) => [m.id, m]));

        const rows = new Map<number, LinkRow[]>();
        for (const link of links) {
            const machine = byId.get(link.machine_id);
            if (machine === undefined) continue;
            const service = services.get(machine.id)?.get(link.service) ?? null;
            const list = rows.get(link.external_service_id) ?? [];
            list.push({
                id: link.id,
                machine: { id: machine.id, name: machine.name },
                service: link.service,
                name: service?.name ?? ExternalServices.nameOf(link.service),
                present: service !== null,
                href:
                    service === null
                        ? null
                        : workspace.url(
                              `/machines/${machine.id}/services/${service.key}`,
                          ),
            });
            rows.set(link.external_service_id, list);
        }

        return rows;
    },

    /** A readable name for a link whose service is gone: `container:redis` is `redis`. */
    nameOf(identity: string): string {
        const at = identity.indexOf(":");

        return at === -1 ? identity : identity.slice(at + 1);
    },
};
