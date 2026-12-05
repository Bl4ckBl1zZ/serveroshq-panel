/**
 * External services: what a workspace uses that doesn't run on one of its machines, the rows
 * the Services pages, the detail page and MCP show, and the services on a machine that can
 * use one.
 *
 *   await ExternalServices.rows(workspace)            // every one, with its links
 *   await ExternalServices.forMachine(machine)        // the ones this machine's services use
 *   await ExternalServices.linkable(machine)          // services on it that can be linked
 *   ExternalServices.rules(workspace, service)        // validation for the add and edit forms
 */
import { Rule } from "@/server/laravel/validation";
import { ExternalService } from "@/server/models/ExternalService";
import { ExternalServiceLink } from "@/server/models/ExternalServiceLink";
import { Machine } from "@/server/models/Machine";
import type { Monitor } from "@/server/models/Monitor";
import type { Workspace } from "@/server/models/Workspace";
import { WorkspaceExport } from "@/server/support/Code/WorkspaceExport";
import { ServiceLabels } from "@/server/support/Deploys/ServiceLabels";

/** up, down, pending and paused come from a monitor; unknown is a service nothing checks. */
export type ExternalStatus = "unknown" | "up" | "down" | "pending" | "paused";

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

export interface ExternalRow {
    id: number;
    name: string;
    kind: string;
    provider: string | null;
    logo: string | null;
    iconUrl: string | null;
    url: string | null;
    notes: string | null;
    source: string;
    status: ExternalStatus;
    href: string;
    links: LinkRow[];
}

/** A host, host:port, or an address with a scheme. Only shown, never fetched by the panel. */
const ADDRESS =
    /^(?:[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+|[A-Za-z0-9.-]+(?::\d{1,5})?)$/;

const LOGO = /^[a-z0-9][a-z0-9.+-]*$/;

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
            kind: ["required", "string", Rule.in([...ExternalService.KINDS])],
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

    messages(): Record<string, string> {
        return {
            "name.unique": "Another external service is already called that.",
            "url.regex":
                "Use an address like https://example.com or a host like db.example.com:5432.",
            "logo.regex": "Pick a logo from the list.",
        };
    },

    /** The form's values, trimmed, with blanks as null. */
    attributes(data: Record<string, unknown>): Record<string, string | null> {
        const text = (key: string): string | null => {
            const value = data[key];
            if (value === null || value === undefined) return null;
            const trimmed = String(value).trim();

            return trimmed === "" ? null : trimmed;
        };

        return {
            name: String(data.name ?? "").trim(),
            kind: String(data.kind ?? ""),
            provider: text("provider"),
            logo: text("logo"),
            url: text("url"),
            notes: text("notes"),
        };
    },

    async status(service: ExternalService): Promise<ExternalStatus> {
        if (service.monitor_id !== null && service.monitor_id !== undefined) {
            const monitor = await service.related<Monitor | null>("monitor");
            if (monitor !== null)
                return monitor.paused
                    ? "paused"
                    : ((monitor.status as ExternalStatus | null) ?? "pending");
        }

        return "unknown";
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

    async row(
        service: ExternalService,
        links: LinkRow[],
    ): Promise<ExternalRow> {
        const workspace = await service.related<Workspace>("workspace");

        return {
            id: service.id,
            name: service.name,
            kind: service.kind,
            provider: service.provider,
            logo: service.logo,
            iconUrl: service.iconUrl(),
            url: service.url,
            notes: service.notes,
            source: service.source(),
            status: await ExternalServices.status(service),
            href: workspace.url(`/external-services/${service.id}`),
            links,
        };
    },

    /** Every external service in the workspace, by name, each with the services that use it. */
    async rows(workspace: Workspace): Promise<ExternalRow[]> {
        const services = await ExternalService.query()
            .where("workspace_id", workspace.id)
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
