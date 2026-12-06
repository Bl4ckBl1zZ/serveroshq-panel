/** resources/js/components/home/home.ts */
import type { ExternalStatus } from '@/ui/components/externalServices/externalServices';
import type { HealthIssue } from '@/ui/lib/healthIssues';
import { trans } from '@/ui/lib/i18n';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export type HomeIssue = HealthIssue & {
    brief: string;
    dismissible: boolean;
    linked?: { key: string; url: string } | null;
};

export type HomeOverview = {
    machines: number;
    online: number;
    offline: string[];
    connecting: number;
    services: number;
    running: number;
    serviceProblems: number;
    monitors: number;
    monitorsDown: number;
    uptime: number | null;
    averageCpu: number | null;
    reporting: number;
};

export type HomeBusy = {
    id: number;
    name: string;
    cpu: number;
};

export type HomeSecurity = {
    package: string | null;
    severity: 'critical' | 'high' | 'medium' | 'low' | 'unknown' | null;
    cves: number;
    exploited: number;
    machines: { id: number; name: string }[];
    affected: number;
    critical: number;
    high: number;
    updates: number;
    checkedAt: string | null;
};

export type HomeBackups = {
    machines: number;
    covered: number;
    failed: number;
    schedule: 'daily' | 'weekly' | null;
    lastRunAt: string | null;
    sources: { id: number; name: string; database: boolean; failed: boolean }[];
    destinations: { id: number; name: string; logo: string | null }[];
};

/** The Railway card (WorkspaceHomeController's HomeRailway), or null when nothing was imported from Railway. */
export type HomeRailway = {
    services: number;
    up: number;
    down: number;
    pending: number;
    paused: number;
    /** Dollars this billing period: the bill so far, the usage so far at list prices, and what Railway expects by the end. */
    cost: {
        current: number | null;
        estimate: number | null;
        usage: number | null;
        currency: 'USD';
        period: { start: string; end: string } | null;
    };
    accounts: { id: number; label: string; href: string; failing: boolean }[];
    top: {
        name: string;
        href: string;
        status: ExternalStatus;
        cost: number | null;
        cpu: number | null;
        memoryBytes: number | null;
    }[];
    syncedAt: string | null;
};

/** What has been spent this billing period: the bill when the token can read it, else the usage at Railway's list prices. */
export function railwaySpent(cost: HomeRailway['cost']): { amount: number; listPrices: boolean } | null {
    if (cost.current !== null) return { amount: cost.current, listPrices: false };
    if (cost.usage !== null) return { amount: cost.usage, listPrices: true };

    return null;
}

/** The line under the Railway card's service count: what isn't running, worst first, or that all are. */
export function railwayStates(railway: Pick<HomeRailway, 'services' | 'up' | 'down' | 'pending' | 'paused'>): { text: string; dot: 'red' | 'blue' | null } {
    const unknown = railway.services - railway.up - railway.down - railway.pending - railway.paused;
    const parts = [
        railway.down > 0 ? trans(':count down', { count: String(railway.down) }) : null,
        railway.pending > 0 ? trans(':count deploying', { count: String(railway.pending) }) : null,
        railway.paused > 0 ? trans(':count paused', { count: String(railway.paused) }) : null,
        unknown > 0 ? trans(':count unknown', { count: String(unknown) }) : null,
    ].filter((part): part is string => part !== null);
    if (parts.length === 0) return { text: trans('All running'), dot: null };

    return { text: parts.join(' · '), dot: railway.down > 0 ? 'red' : railway.pending > 0 ? 'blue' : null };
}

export const BUSY_CPU = 80;
export const WARM_CPU = 60;

export function issueHref(href: string, workspaceUrl: string): string {
    const base = workspaceUrl.replace(/\/$/, '');
    if (
        href !== base &&
        !href.startsWith(`${base}/`) &&
        !href.startsWith(`${base}?`)
    ) {
        return href;
    }

    return workspacePath(href.slice(base.length) || '/');
}
