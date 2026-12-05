/**
 * src/ui/pages/workspace/ExternalServiceShow.tsx rendered on the server for a service imported
 * from Railway: its Railway sections come after the title and before Used by, say what the props
 * say, and offer changes only to people who can make them. A smoke check: the header's actions
 * render through a portal in the browser, and timers and dialogs aren't covered.
 */
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ExternalServiceRow } from '@/ui/components/externalServices/externalServices';
import type { RailwayDeployments, RailwayHistory, RailwayOverview } from '@/ui/components/externalServices/railway';
import { money } from '@/ui/components/integrations/integrations';

const shared = vi.hoisted(() => ({
    page: {
        component: 'workspace/ExternalServiceShow',
        url: '/acme/external-services/7',
        props: { workspace: { slug: 'acme' }, workspaceAccess: { permissions: ['manage-machines'] }, errors: {} } as Record<string, unknown>,
    },
}));

vi.mock('@/ui/lib/inertia', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/ui/lib/inertia')>();
    const { createElement: h } = await import('react');

    return {
        ...original,
        usePage: () => shared.page,
        currentPage: () => shared.page,
        Head: () => null,
        Link: ({ href, children, className, title }: { href: string; children?: ReactNode; className?: string; title?: string }) => h('a', { href, className, title }, children),
    };
});

const { default: ExternalServiceShow } = await import('@/ui/pages/workspace/ExternalServiceShow');

const service: ExternalServiceRow = {
    id: 7,
    name: 'shop-web',
    kind: 'app',
    provider: 'Railway',
    logo: 'railway',
    iconUrl: null,
    url: null,
    host: null,
    port: null,
    notes: null,
    source: 'integrated',
    status: 'pending',
    href: '/acme/external-services/7',
    links: [],
    railway: { cpu: 0.25, cpuLimit: 2, memoryBytes: 512 * 1024 ** 2, memoryLimitBytes: 4 * 1024 ** 3, cost: 1.23, at: null, project: 'shop', environment: 'production' },
};

function overview(manage: boolean, failing = false): RailwayOverview {
    return {
        project: { id: 'prj_1', name: 'shop' },
        environment: { id: 'env_1', name: 'production' },
        service: { id: 'svc_1', name: 'web' },
        dashboard: 'https://railway.com/project/prj_1/service/svc_1?environmentId=env_1',
        integration: { id: 3, label: 'Acme Railway', href: '/acme/integrations/3', failing },
        details: {
            status: 'pending',
            deployment: { id: 'dep_2', status: 'BUILDING', createdAt: '2026-12-05T09:00:00Z', stopped: false, canRedeploy: true, canRollback: false },
            source: { image: null, repo: 'acme/shop' },
            domains: ['shop.up.railway.app'],
            region: 'europe-west4',
            replicas: 1,
            dashboard: 'https://railway.com/project/prj_1/service/svc_1?environmentId=env_1',
            volumes: [{ mountPath: '/data', sizeMb: 5_000, usedMb: 1_250 }],
        },
        metrics: null,
        cost: { amount: 1.23, at: '2026-12-05T09:00:00Z', period: null },
        syncedAt: '2026-12-05T09:55:00Z',
        syncError: null,
        can: { manage },
    };
}

const deployments: RailwayDeployments = {
    list: [
        { id: 'dep_2', status: 'BUILDING', state: 'pending', createdAt: '2026-12-05T09:00:00Z', commit: { hash: 'abcdef1234567', message: 'Faster checkout' }, canRollback: false, canCancel: true, stopped: false, current: false },
        { id: 'dep_1', status: 'SUCCESS', state: 'up', createdAt: '2026-12-04T09:00:00Z', commit: { hash: '1234567abcdef', message: 'First' }, canRollback: true, canCancel: false, stopped: false, current: true },
        { id: 'dep_0', status: 'REMOVED', state: 'paused', createdAt: '2026-12-03T09:00:00Z', commit: null, canRollback: true, canCancel: false, stopped: false, current: false },
    ],
    error: null,
};

const history: RailwayHistory = {
    range: '24h',
    points: [
        { ts: 1_796_500_000, cpu: 0.2, cpuLimit: 2, memoryGb: 0.5, memoryLimitGb: 4, diskGb: 1.2, networkRxGb: 0.001, networkTxGb: 0.002 },
        { ts: 1_796_500_240, cpu: 0.3, cpuLimit: 2, memoryGb: 0.6, memoryLimitGb: 4, diskGb: 1.2, networkRxGb: 0.001, networkTxGb: 0.002 },
    ],
    error: null,
};

function render(props: Record<string, unknown>): string {
    return renderToStaticMarkup(
        createElement(ExternalServiceShow, {
            workspace: { slug: 'acme' } as never,
            service,
            login: null,
            kinds: ['app'],
            railway: null,
            railwayDeployments: null,
            railwayLimits: { limits: { vcpus: 2, memoryGb: 4, override: true }, error: null },
            railwayHistory: null,
            railwayRange: null,
            ...props,
        }),
    );
}

describe('the page of a service imported from Railway', () => {
    it('shows what Railway says about it after the title and before Used by', () => {
        const html = render({ railway: overview(true), railwayDeployments: deployments, railwayHistory: history, railwayRange: '24h' });

        expect(html.indexOf('shop-web')).toBeLessThan(html.indexOf('Latest deploy'));
        expect(html.indexOf('Latest deploy')).toBeLessThan(html.indexOf('Used by'));
        for (const text of ['Deploying', 'Building', 'acme/shop', 'europe-west4', '2 vCPU · 4 GB', 'https://shop.up.railway.app', '/data', 'Acme Railway', 'This billing period', money(1.23, 'USD'), 'at Railway’s list prices']) {
            expect(html, text).toContain(text);
        }
        // Its status reads as a deploy, not a monitor's first check.
        expect(html).not.toContain('Checking');
        expect(html).not.toContain('Nothing checks this service yet');
        // The charts, with the volume's.
        for (const text of ['CPU, limit 2 vCPU', 'Memory, limit 4 GB', 'Network per 4 minutes', 'Disk, limit 5 GB']) expect(html, text).toContain(text);
        expect(html).toContain(' of 5 GB');
        // Its deployments, the one it runs marked, and what can be done with each.
        for (const text of ['abcdef1', 'Faster checkout', 'Running', 'Removed', 'Cancel deploy', 'Roll back', 'Logs']) expect(html, text).toContain(text);
        expect(html.match(/>Roll back</g)).toHaveLength(1);
    });

    it('offers no changes to people who can only look', () => {
        const html = render({ railway: overview(false), railwayDeployments: deployments, railwayHistory: history, railwayRange: '24h' });

        expect(html).toContain('Faster checkout');
        for (const text of ['Cancel deploy', 'Roll back', '>Logs<']) expect(html, text).not.toContain(text);
    });

    it('says why changes are off while Railway refuses the account’s token', () => {
        const html = render({ railway: overview(true, true), railwayDeployments: deployments, railwayHistory: history, railwayRange: '24h' });

        expect(html).toContain('Railway stopped taking the token of Acme Railway, so changes from here are off until you connect it again.');
    });

    it('shows skeletons while Railway is read', () => {
        const html = render({ railway: undefined, railwayDeployments: undefined, railwayHistory: undefined, railwayRange: '24h' });

        expect(html).toContain('animate-pulse');
        expect(html).toContain('Used by');
        expect(html).not.toContain('Latest deploy');
    });

    it('leaves the Railway sections out for any other service', () => {
        const html = render({ service: { ...service, railway: null, source: 'placeholder', status: 'unknown' } });

        expect(html).toContain('Nothing checks this service yet');
        for (const text of ['Latest deploy', 'Deployments', 'This billing period']) expect(html, text).not.toContain(text);
    });
});