/** External services: what a workspace uses that doesn't run on one of its machines. */
import type { FilledIconName } from "@/ui/components/icons/filledIcons";
import { trans } from "@/ui/lib/i18n";

export const EXTERNAL_KINDS = [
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

export type ExternalKind = (typeof EXTERNAL_KINDS)[number];

export type ExternalStatus = "unknown" | "up" | "down" | "pending" | "paused";

export type ExternalLink = {
    id: number;
    machine: { id: number; name: string };
    service: string;
    name: string;
    present: boolean;
    href: string | null;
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

export function externalStatus(status: ExternalStatus): {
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
            return { dot: "bg-[#f5a833]", label: trans("Checking"), tone: "" };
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

/** Only web addresses become links; a host or a database address is shown as text. */
export function webAddress(url: string | null): string | null {
    return url !== null && /^https?:\/\//i.test(url) ? url : null;
}
