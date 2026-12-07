/** External services: what a workspace uses that doesn't run on one of its machines. */
import type { FilledIconName } from "@/ui/components/icons/filledIcons";
import { money } from "@/ui/components/integrations/integrations";
import { bytesLabel } from "@/ui/components/machines/machineFormat";
import { trans } from "@/ui/lib/i18n";

/**
 * The kinds the add dialog offers, as ExternalService.ADDABLE_KINDS on the server: the ones the
 * panel can do something with. Other kinds (cache, queue, app from a Railway import, or one
 * added before) show, but can't be picked.
 */
export const ADDABLE_KINDS = ["database", "storage", "api"] as const;

/** What a service may be saved as: ADDABLE_KINDS and its own kind (ExternalService.kindsFor()). */
export function kindsFor(service: { kind: string } | null): string[] {
    const kinds: string[] = [...ADDABLE_KINDS];
    if (service !== null && !kinds.includes(service.kind))
        kinds.push(service.kind);

    return kinds;
}

export type ExternalStatus = "unknown" | "up" | "down" | "pending" | "paused";

export type ExternalLink = {
    id: number;
    machine: { id: number; name: string };
    service: string;
    name: string;
    present: boolean;
    href: string | null;
};

/**
 * A service imported from Railway, as the last sync saw it: CPU in vCPUs, memory in bytes,
 * and dollars this billing period at Railway's list prices. Null where Railway had nothing.
 */
type ExternalRailway = {
    cpu: number | null;
    cpuLimit: number | null;
    memoryBytes: number | null;
    memoryLimitBytes: number | null;
    cost: number | null;
    at: string | null;
    project: string;
    environment: string;
};

export type ExternalServiceRow = {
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
    source: "placeholder" | "monitored" | "integrated";
    status: ExternalStatus;
    href: string;
    links: ExternalLink[];
    /** Only for a service imported from Railway. */
    railway: ExternalRailway | null;
};

/**
 * How to sign in, for the edit dialog. The password and secret key are never sent back, only
 * whether one is saved.
 */
export type ExternalLogin = {
    username: string | null;
    accessKey: string | null;
    password: boolean;
    secretKey: boolean;
};

export type ExternalOption = Pick<
    ExternalServiceRow,
    "id" | "name" | "kind" | "provider" | "logo" | "iconUrl"
>;

/** A service on a machine that can use an external service. */
export type LinkableService = {
    id: string;
    name: string;
    key: string;
    logo: string | null;
    iconUrl: string | null;
};

/** The machine page's `externalServices` prop. */
export type MachineExternals = {
    linked: ExternalServiceRow[];
    options: ExternalOption[];
    services: LinkableService[];
};

export function kindLabel(kind: string): string {
    switch (kind) {
        case "database":
            return trans("Database");
        case "storage":
            return trans("Storage");
        case "cache":
            return trans("Cache");
        case "queue":
            return trans("Queue");
        case "email":
            return trans("Email");
        case "cdn":
            return trans("CDN");
        case "auth":
            return trans("Auth");
        case "api":
            return trans("API");
        case "app":
            return trans("App");
        default:
            return trans("Other");
    }
}

export function kindIcon(kind: string): FilledIconName {
    switch (kind) {
        case "database":
            return "database-fill";
        case "storage":
            return "archive";
        case "cache":
            return "layers-fill";
        case "queue":
            return "list-checks";
        case "email":
            return "mail-fill";
        case "cdn":
            return "globe-fill";
        case "auth":
            return "key-fill";
        case "api":
            return "plug";
        case "app":
            return "projects-fill";
        default:
            return "package-fill";
    }
}

/**
 * How a kind is signed in to, as ExternalService.loginKind() on the server: `server` asks for
 * a host, port, username and password, `keys` for an access key and secret key.
 */
export function loginKind(kind: string): "server" | "keys" | null {
    if (["database", "cache", "queue", "cdn"].includes(kind)) return "server";
    if (kind === "storage") return "keys";

    return null;
}

/** The usual port for a kind, as a placeholder. */
export function kindPort(kind: string): string {
    switch (kind) {
        case "database":
            return "5432";
        case "cache":
            return "6379";
        case "queue":
            return "5672";
        default:
            return "443";
    }
}

/** Its host and port, like db.example.com:5432 or [2001:db8::1]:5432, or null without a host. */
export function hostAddress(
    service: Pick<ExternalServiceRow, "host" | "port">,
): string | null {
    if (!service.host) return null;
    if (service.port === null || service.port === undefined)
        return service.host;

    return service.host.includes(":")
        ? `[${service.host}]:${service.port}`
        : `${service.host}:${service.port}`;
}

/** "Cloudflare R2 · Storage", or just the kind. */
export function externalSubtitle(
    service: Pick<ExternalServiceRow, "provider" | "kind">,
): string {
    return [service.provider, kindLabel(service.kind)]
        .filter(Boolean)
        .join(" · ");
}

/** Where in Railway it runs: "shop / production". */
function railwayPlace(
    railway: Pick<ExternalRailway, "project" | "environment">,
): string {
    return `${railway.project} / ${railway.environment}`;
}

/**
 * The Services list's line under the name: "Railway · shop / production · $1.23 this period"
 * (Railway's billing period) for a service imported from Railway, else externalSubtitle().
 */
export function externalRowSubtitle(
    service: Pick<ExternalServiceRow, "provider" | "kind" | "railway">,
): string {
    const railway = service.railway;
    if (!railway) return externalSubtitle(service);

    return [
        service.provider ?? "Railway",
        railwayPlace(railway),
        railway.cost === null
            ? null
            : trans(":amount this period", {
                  amount: money(railway.cost, "USD"),
              }),
    ]
        .filter(Boolean)
        .join(" · ");
}

/** A count of vCPUs: 0.25, 1.5, 8. */
export function vcpus(value: number): string {
    const digits = value >= 10 ? 0 : value >= 1 ? 1 : 2;

    return String(Number(value.toFixed(digits)));
}

/**
 * CPU as the Services list shows a container's: the share of the most it can use (Railway's
 * limit here, the whole machine for a container), with the vCPUs in the title. Without a
 * limit, only the vCPUs.
 */
export function railwayCpu(
    railway: Pick<ExternalRailway, "cpu" | "cpuLimit">,
): { percent: number | null; label: string; title: string } | null {
    if (railway.cpu === null) return null;
    const used = vcpus(railway.cpu);
    if (!railway.cpuLimit) {
        const label = trans(":count vCPU", { count: used });

        return { percent: null, label, title: label };
    }
    const percent = Math.round((railway.cpu / railway.cpuLimit) * 100);

    return {
        percent,
        label: `${percent}%`,
        title: trans(":used of :limit vCPU", {
            used,
            limit: vcpus(railway.cpuLimit),
        }),
    };
}

/** Memory as the Services list shows a container's: what is in use and its share of the limit, with both in the title. */
export function railwayMemory(
    railway: Pick<ExternalRailway, "memoryBytes" | "memoryLimitBytes">,
): { used: number; percent: number; title: string } | null {
    if (railway.memoryBytes === null) return null;
    const used = railway.memoryBytes;
    const limit = railway.memoryLimitBytes;

    return {
        used,
        percent: limit ? (used / limit) * 100 : 0,
        title: limit
            ? trans(":used of :limit", {
                  used: bytesLabel(used),
                  limit: bytesLabel(limit),
              })
            : bytesLabel(used),
    };
}

/**
 * A status's dot and word. Pending is a monitor's first check, or for a service imported from
 * Railway (`railway`) a deploy on its way.
 */
export function externalStatus(
    status: ExternalStatus,
    railway = false,
): {
    dot: string;
    label: string;
    tone: string;
} {
    switch (status) {
        case "up":
            return { dot: "bg-status-live", label: trans("Up"), tone: "" };
        case "down":
            return {
                dot: "bg-status-down",
                label: trans("Down"),
                tone: "text-status-down",
            };
        case "pending":
            return railway
                ? {
                      dot: "bg-status-deploying",
                      label: trans("Deploying"),
                      tone: "",
                  }
                : {
                      dot: "bg-[#f5a833]",
                      label: trans("Checking"),
                      tone: "",
                  };
        case "paused":
            return {
                dot: "bg-[#a3a3a3] dark:bg-[#6b6b6b]",
                label: trans("Paused"),
                tone: "",
            };
        default:
            return {
                dot: "bg-[#a3a3a3] dark:bg-[#6b6b6b]",
                label: trans("Unknown"),
                tone: "",
            };
    }
}

/** A row's status, as externalStatus() words it for what the row is. */
export function externalRowStatus(
    service: Pick<ExternalServiceRow, "status" | "railway">,
): ReturnType<typeof externalStatus> {
    return externalStatus(
        service.status,
        service.railway !== null && service.railway !== undefined,
    );
}

/** Only web addresses become links; a host or a database address is shown as text. */
export function webAddress(url: string | null): string | null {
    return url !== null && /^https?:\/\//i.test(url) ? url : null;
}
