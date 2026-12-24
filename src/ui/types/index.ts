/** resources/js/types (index.ts + global.d.ts's shared page props). */
import type { Auth } from './auth';
import type { WorkspaceAccess, WorkspaceSummary } from './workspace';

export * from './auth';
export * from './navigation';
export * from './ui';
export * from './workspace';

/** HandleInertiaRequests::share (resources/js/types/global.d.ts sharedPageProps). */
export type SharedProps = {
    name: string;
    appUrl: string;
    /** True on a self-hosted panel, false on serveros.com. */
    selfHostedEdition: boolean;
    dashboardUrl: string;
    statusUrl: string | null;
    brand: {
        company: string | null;
        terms: string | null;
        privacy: string | null;
        source: string | null;
        discord: string | null;
    };
    docsUrl: string;
    feedbackUrl: string | null;
    promo: { code: string; offer: string } | null;
    cloudCredit?: string | null;
    workspaceNotice?: {
        text: string;
        action: string;
        href: string;
        image?: string | null;
        /** Defaults to 'brand'. */
        tone?: 'calm' | 'brand';
        /** Open the link in a new tab. */
        newTab?: boolean;
        /** Hideable for `days`, remembered in this browser under `key`. */
        dismiss?: { key: string; days: number } | null;
    } | null;
    upgrade?: { href: string; label: string } | null;
    auth: Auth;
    workspaces: WorkspaceSummary[];
    workspaceAccess: WorkspaceAccess | null;
    workspaceBase?: string | null;
    /** The new dashboard's phone layout (SERVEROS_MOBILE). */
    mobileLayout?: boolean;
    sidebarOpen: boolean;
    locale?: string;
    errors: Record<string, string>;
    [key: string]: unknown;
};
