/** A Railway account's deferred `account` prop (RailwayProvider.accountPage() on the server). */
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import { trans } from '@/ui/lib/i18n';

export type RailwayServiceStatus = 'up' | 'down' | 'pending' | 'paused' | 'unknown';

export type RailwayWorkspace = {
    id: string;
    name: string;
};

export type RailwayDeployment = {
    id: string;
    status: string;
    createdAt: string;
    stopped: boolean;
    canRedeploy: boolean;
    canRollback: boolean;
};

/** The deployment a service runs now, which isn't always its latest. */
export type RailwayRunning = {
    id: string;
    status: string;
    createdAt: string;
    stopped: boolean;
};

export type RailwayService = {
    serviceId: string;
    environmentId: string;
    projectId: string;
    name: string;
    /** From the latest deployment and the one running now. */
    status: RailwayServiceStatus;
    /** The newest deployment made. */
    deployment: RailwayDeployment | null;
    running: RailwayRunning | null;
    source: { image: string | null; repo: string | null } | null;
    domains: string[];
    region: string | null;
    replicas: number | null;
    /** The service in Railway's dashboard. */
    url: string;
};

export type RailwayEnvironment = {
    id: string;
    name: string;
    /** A pull request environment. */
    ephemeral: boolean;
    canAccess: boolean;
    services: RailwayService[];
};

export type RailwayProject = {
    id: string;
    name: string;
    url: string;
    workspace: RailwayWorkspace;
    environments: RailwayEnvironment[];
    more: boolean;
};

export type RailwayInventory = {
    workspaces: RailwayWorkspace[];
    projects: RailwayProject[];
    more: boolean;
    fetchedAt: string;
};

export type RailwayImported = {
    externalServiceId: number;
    href: string;
};

/** Where a new service can go (RailwayCreate.optionsFrom() on the server). */
export type RailwayCreateOptions = {
    workspaces: RailwayWorkspace[];
    /** Only the environments the token can open, pull request environments last. */
    projects: { id: string; name: string; workspaceId: string; environments: { id: string; name: string }[] }[];
    /** The databases, by Railway's template code: postgres, redis, mysql, mongo. */
    templates: { code: string; name: string }[];
};

export type RailwaySourceKind = 'image' | 'repo' | 'template';

/**
 * POST workspace.integrations.railway.services.store. `project_id` and `environment_id` for a
 * project the token sees, or `new_project` (and `workspace_id` when there are several). Errors
 * come back under each field, or `railway` for Railway's own words.
 */
export type RailwayNewServiceBody = {
    project_id: string | null;
    environment_id: string | null;
    new_project: string | null;
    workspace_id: string | null;
    name: string;
    source: RailwaySourceKind;
    image: string | null;
    repo: string | null;
    branch: string | null;
    template: string | null;
};

export type RailwayAccount = {
    kind: 'railway';
    inventory: RailwayInventory | null;
    error: string | null;
    /** By railwayKey(). */
    imported: Record<string, RailwayImported>;
    canImport: boolean;
    /** Null for people who can't change things, or when Railway couldn't be read. */
    create?: RailwayCreateOptions | null;
};

/** How a service in an environment is keyed, as RailwayImport.key() on the server. */
export function railwayKey(environmentId: string, serviceId: string): string {
    return `${environmentId}:${serviceId}`;
}

export function railwayStatus(service: Pick<RailwayService, 'status' | 'deployment'>): { status: DashStatus; label: string } {
    switch (service.status) {
        case 'up':
            return { status: 'live', label: trans('Up') };
        case 'down':
            return { status: 'down', label: trans('Down') };
        case 'pending':
            return { status: 'deploying', label: trans('Deploying') };
        case 'paused':
            return { status: 'stopped', label: trans('Paused') };
        default:
            return { status: 'stopped', label: service.deployment === null ? trans('Not deployed yet') : trans('Unknown') };
    }
}

/** What it runs from: its image, else its repository. */
export function railwaySource(service: Pick<RailwayService, 'source'>): string | null {
    return service.source?.image ?? service.source?.repo ?? null;
}
