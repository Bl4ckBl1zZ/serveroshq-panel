/**
 * src/ui/components/apps/AppLoadBalancer.tsx and AppElasticNodes.tsx (the Scaling tab's load
 * balancer and cloud worker trays) rendered on the server: they say what the props say, show
 * the chosen driver's fields, and offer changes only to people who can make them. A smoke check:
 * saving, syncing and the provider options load aren't covered.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AppElasticNodes from '@/ui/components/apps/AppElasticNodes';
import type { ElasticProps } from '@/ui/components/apps/AppElasticNodes';
import AppLoadBalancer from '@/ui/components/apps/AppLoadBalancer';
import type { LoadBalancerProps } from '@/ui/components/apps/AppLoadBalancer';

const balancer = (change: Partial<LoadBalancerProps> = {}): LoadBalancerProps => ({
    enabled: true,
    recommended: 'entry_proxy',
    setting: {
        driver: 'external',
        steering: 'off',
        sessionAffinity: 'none',
        tlsMode: 'dns01',
        edgeNodes: [],
        integrationId: null,
        region: null,
        protocol: 'http',
        forceDnsFallback: false,
    },
    state: 'active',
    mode: null,
    address: null,
    hostname: null,
    error: null,
    syncedAt: null,
    hasOriginCa: false,
    origins: [
        {
            machineId: 1,
            machineName: 'web-1',
            address: '203.0.113.10',
            port: 443,
            replicas: 2,
            weight: 0.5,
            tunnelTarget: null,
            wireguardIp: '10.90.0.1',
            ports: [21000, 21001],
            isEntry: true,
            healthy: true,
        },
        {
            machineId: 2,
            machineName: 'worker-b',
            address: '203.0.113.11',
            port: 443,
            replicas: 2,
            weight: 0.5,
            tunnelTarget: null,
            wireguardIp: '10.90.0.2',
            ports: [21000, 21001],
            isEntry: false,
            healthy: false,
        },
    ],
    drivers: [
        { key: 'entry_proxy', name: 'Entry proxy', description: 'The app machine’s proxy.', needsMultiEntry: false, usable: true, reason: null, details: {} },
        { key: 'external', name: 'External', description: 'Your own load balancer.', needsMultiEntry: true, usable: true, reason: null, details: {} },
        { key: 'cloud_lb', name: 'Cloud load balancer', description: 'A provider’s.', needsMultiEntry: true, usable: false, reason: 'Connect an account first.', details: { accounts: [] } },
    ],
    details: {
        healthPath: '/up',
        expectedStatus: 204,
        dnsRecords: [{ type: 'A', name: 'shop.example.test', value: '203.0.113.10', machine: 'web-1', weight: 1 }],
        haproxy: 'backend shop',
        nginx: 'upstream shop {}',
    },
    ...change,
});

const elastic = (change: Partial<ElasticProps> = {}): ElasticProps => ({
    enabled: true,
    inProject: true,
    setting: {
        enabled: true,
        integrationId: null,
        location: null,
        serverType: null,
        image: null,
        minNodes: 0,
        maxNodes: 3,
        idleMinutes: 15,
        hourlyCap: null,
    },
    accounts: [{ id: 4, provider: 'hetzner', providerName: 'Hetzner Cloud', label: 'Hetzner' }],
    activeHourly: 0.0119,
    currency: 'EUR',
    paused: false,
    failuresBeforePause: 3,
    nodes: [
        {
            id: 9,
            name: 'shop-worker-1',
            serverId: '501',
            machineId: 12,
            provider: 'Hetzner Cloud',
            location: 'fsn1',
            serverType: 'cx22',
            hourlyCost: 0.0119,
            currency: 'EUR',
            state: 'ready',
            error: null,
            copies: 1,
            address: '198.51.100.7',
            idleSince: null,
            readyAt: null,
            createdAt: null,
        },
    ],
    ...change,
});

const common = { service: 'shop', workspaceSlug: 'acme', machineId: 1, online: true };

describe('the load balancer tray', () => {
    it('shows the external driver’s health check, records and live origins', () => {
        const html = renderToStaticMarkup(createElement(AppLoadBalancer, { ...common, canManage: true, loadBalancer: balancer() }));

        expect(html).toContain('Load balancer');
        expect(html).toContain('/up');
        expect(html).toContain('shop.example.test');
        expect(html).toContain('worker-b');
        expect(html).toContain('Not reporting');
        expect(html).toContain('Entry machine');
        expect(html).toContain('Connect an account first.');
        expect(html).toContain('Save load balancer');
        expect(html).toContain('Sync now');
    });

    it('offers no changes to people who can’t make them, and says when the workspace doesn’t have it', () => {
        const html = renderToStaticMarkup(createElement(AppLoadBalancer, { ...common, canManage: false, loadBalancer: balancer({ enabled: false, state: 'idle' }) }));

        expect(html).toContain('Load balancing isn’t enabled on this workspace.');
        expect(html).not.toContain('Save load balancer');
        expect(html).not.toContain('Sync now');
    });
});

describe('the cloud workers tray', () => {
    it('lists the workers and what they cost', () => {
        const html = renderToStaticMarkup(createElement(AppElasticNodes, { ...common, canManage: true, elastic: elastic() }));

        expect(html).toContain('Cloud workers');
        expect(html).toContain('shop-worker-1');
        expect(html).toContain('fsn1 · cx22');
        expect(html).toContain('1 running');
        expect(html).toContain('Add worker');
        expect(html).toContain('Remove');
    });

    it('says when new workers are paused, and when the app isn’t in a project', () => {
        const paused = renderToStaticMarkup(createElement(AppElasticNodes, { ...common, canManage: true, elastic: elastic({ paused: true }) }));
        expect(paused).toContain('the last 3 failed to come up');

        const alone = renderToStaticMarkup(createElement(AppElasticNodes, { ...common, canManage: true, elastic: elastic({ inProject: false }) }));
        expect(alone).toContain('Add shop to a project to use them.');
        expect(alone).not.toContain('Add worker');
    });
});
