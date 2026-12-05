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

export type RailwayService = {
    serviceId: string;
    environmentId: string;
    projectId: string;
    name: string;
    status: RailwayServiceStatus;
    deployment: RailwayDeployment | null;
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

export type RailwayAccount = {
    kind: 'railway';
    inventory: RailwayInventory | null;
    error: string | null;
    /** By railwayKey(). */
    imported: Record<string, RailwayImported>;
    canImport: boolean;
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
