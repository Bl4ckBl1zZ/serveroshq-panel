/**
 * How the panel words and works a service imported from Railway: the services tray on the account
 * page (integrations/railway.ts), the service's page (externalServices/railway.ts and
 * useRailwayActions.ts), its row on the Services list (externalServices.ts) and the home page's
 * Railway card (home/home.ts).
 */
import { describe, expect, it } from 'vitest';
import { RailwayActions } from '@/server/support/Integrations/Railway/RailwayActions';
import { RailwayImport } from '@/server/support/Integrations/Railway/RailwayImport';
import { RailwayMetrics } from '@/server/support/Integrations/Railway/RailwayMetrics';
import { externalRowStatus, externalRowSubtitle, externalStatus, railwayCpu, railwayMemory, vcpus } from '@/ui/components/externalServices/externalServices';
import {
    RAILWAY_BOUNDS,
    RAILWAY_HISTORY_EVERY,
    RAILWAY_POLL_DEPLOYING,
    RAILWAY_POLL_IDLE,
    RAILWAY_RANGES,
    railwayDeploymentBadge,
    railwayDomainHref,
    railwayHistoryRefreshes,
    railwayLogKindFor,
    railwayLogsError,
    railwayLogTone,
    railwayMbBytes,
    railwayNetworkTitle,
    railwayPollEvery,
    railwayPollProps,
    railwayRangeLabel,
    railwayResizeBody,
    railwaySizeLabel,
    railwayVolumeUse,
} from '@/ui/components/externalServices/railway';
import { railwayError } from '@/ui/components/externalServices/useRailwayActions';
import { railwaySpent, railwayStates } from '@/ui/components/home/home';
import { money } from '@/ui/components/integrations/integrations';
import { railwayKey, railwaySource, railwayStatus } from '@/ui/components/integrations/railway';
import { bytesLabel } from '@/ui/components/machines/machineFormat';

const usage = { cpu: 0.25, cpuLimit: 8, memoryBytes: 512 * 1024 ** 2, memoryLimitBytes: 8 * 1024 ** 3, cost: 1.23, at: null, project: 'shop', environment: 'production' };
const STATES = ['up', 'down', 'pending', 'paused', 'unknown'] as const;

describe('a Railway service’s state', () => {
    it('is a badge in the tray, where one that never deployed is not deployed yet, and on its page, where a stopped deploy is stopped', () => {
        const deployment = { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:00:00.000Z', stopped: false, canRedeploy: true, canRollback: true };

        expect(STATES.map((status) => railwayStatus({ status, deployment }))).toEqual([
            { status: 'live', label: 'Up' },
            { status: 'down', label: 'Down' },
            { status: 'deploying', label: 'Deploying' },
            { status: 'stopped', label: 'Paused' },
            { status: 'stopped', label: 'Unknown' },
        ]);
        expect(railwayStatus({ status: 'unknown', deployment: null })).toEqual({ status: 'stopped', label: 'Not deployed yet' });
        expect(STATES.map((state) => Object.values(railwayDeploymentBadge(state)).join(' '))).toEqual(['live Up', 'down Down', 'deploying Deploying', 'stopped Stopped', 'stopped Unknown']);
    });

    it('reads Deploying on the Services list and the home page, where a monitor’s first check reads Checking', () => {
        expect([externalStatus('pending', true).label, externalStatus('pending').label]).toEqual(['Deploying', 'Checking']);
        expect([externalRowStatus({ status: 'pending', railway: usage }).label, externalRowStatus({ status: 'pending', railway: null }).label]).toEqual(['Deploying', 'Checking']);
        expect(externalRowStatus({ status: 'down', railway: usage })).toEqual(externalStatus('down'));
    });

    it('is keyed in the tray as the server keys it, with what it runs from: its image, else its repository', () => {
        expect(railwayKey('env-1', 'svc-1')).toBe(RailwayImport.key('env-1', 'svc-1'));
        expect([{ image: 'redis:7', repo: null }, { image: null, repo: 'acme/shop' }, null].map((source) => railwaySource({ source }))).toEqual(['redis:7', 'acme/shop', null]);
    });
});

describe('a Railway service’s page', () => {
    it('reads Railway every 10 seconds while it or a deployment is on its way, else every minute, asking only for what costs no request', () => {
        const up = { details: { status: 'up' as const } };
        const building = { list: [{ state: 'up' as const, status: 'SUCCESS' }, { state: 'pending' as const, status: 'BUILDING' }] };

        expect([RAILWAY_POLL_DEPLOYING, RAILWAY_POLL_IDLE, RAILWAY_HISTORY_EVERY]).toEqual([10_000, 60_000, 300_000]);
        expect(railwayPollEvery(up, { list: [building.list[0]] })).toBe(RAILWAY_POLL_IDLE);
        expect(railwayPollEvery({ details: { status: 'pending' } }, { list: [] })).toBe(RAILWAY_POLL_DEPLOYING);
        expect(railwayPollEvery(up, building)).toBe(RAILWAY_POLL_DEPLOYING);
        // Still loading: nothing says it's deploying.
        expect([railwayPollEvery(undefined, undefined), railwayPollEvery({ details: null }, null)]).toEqual([RAILWAY_POLL_IDLE, RAILWAY_POLL_IDLE]);
        expect(railwayPollProps(up, { list: [building.list[0]] })).toEqual(['service', 'railway']);
        expect(railwayPollProps({ details: { status: 'pending' } }, null)).toEqual(['service', 'railway', 'railwayDeployments']);
        // The short ranges' charts are read again; the long ones are left.
        expect(RAILWAY_RANGES.filter(railwayHistoryRefreshes)).toEqual(['1h', '6h']);
    });

    it('offers the server’s ranges, each named, and says what a network point adds up at each one’s sample rate', () => {
        expect(RAILWAY_RANGES).toEqual(Object.keys(RailwayMetrics.RANGES));
        expect(RAILWAY_RANGES.map(railwayRangeLabel)).toEqual(['last hour', 'last 6 hours', 'last 24 hours', 'last 7 days', 'last 30 days']);
        expect(RAILWAY_RANGES.map(railwayNetworkTitle)).toEqual(['Network per 30 seconds', 'Network per minute', 'Network per 4 minutes', 'Network per hour', 'Network per 4 hours']);
    });

    it('opens the build log of a deploy still building or one that failed, else the deploy log, and colours a line by its severity', () => {
        expect(['QUEUED', 'WAITING', 'INITIALIZING', 'BUILDING', 'FAILED'].map((status) => railwayLogKindFor({ status }))).toEqual(Array(5).fill('build'));
        expect(['DEPLOYING', 'SUCCESS', 'CRASHED', 'REMOVED', 'SLEEPING'].map((status) => railwayLogKindFor({ status }))).toEqual(Array(5).fill('deploy'));
        expect(['error', 'ERR', 'fatal', 'warn', 'Warning', 'debug', 'trace', 'info', null, 'notice'].map(railwayLogTone)).toEqual(['error', 'error', 'error', 'warn', 'warn', 'debug', 'debug', 'info', 'info', 'info']);
    });

    it('says why a log couldn’t be read: Railway’s words, a deploy that isn’t there, or too many reads', () => {
        expect(railwayLogsError(422, { error: 'Railway didn’t answer.' })).toBe('Railway didn’t answer.');
        expect(railwayLogsError(422, { message: 'The given data was invalid.', errors: { kind: ['Pick build or deploy.'] } })).toBe('Pick build or deploy.');
        expect(railwayLogsError(404, { message: 'Not Found' })).toBe('Railway doesn’t list that deploy for this service any more. Refresh the page and try again.');
        expect(railwayLogsError(429, { message: 'Too Many Attempts.' })).toBe('Too many tries. Wait a minute, then try again.');
        expect(railwayLogsError(403, null)).toBe('You don’t have permission to do that in this workspace.');
    });

    it('says what each replica may use, Railway’s default when nothing is set, and nothing when unknown', () => {
        expect(railwaySizeLabel({ vcpus: 2, memoryGb: 4, override: true })).toBe('2 vCPU · 4 GB');
        expect(railwaySizeLabel({ vcpus: 0.5, memoryGb: 0.5, override: false })).toBe('0.5 vCPU · 512 MB');
        expect(railwaySizeLabel({ vcpus: 8, memoryGb: null, override: false })).toBe('8 vCPU · –');
        expect(railwaySizeLabel({ vcpus: null, memoryGb: null, override: false })).toBe('Railway’s default');
        expect([railwaySizeLabel({ vcpus: null, memoryGb: null, override: true }), railwaySizeLabel(null)]).toEqual([null, null]);
    });

    it('sends only the sizes that changed, as numbers, within the server’s bounds', () => {
        const now = { vcpus: 2, memoryGb: 4, replicas: 1 };

        expect(railwayResizeBody({ vcpus: '2', memoryGb: '4', replicas: '1' }, now)).toEqual({});
        expect(railwayResizeBody({ vcpus: '2.5', memoryGb: '4', replicas: '1' }, now)).toEqual({ vcpus: 2.5 });
        expect(railwayResizeBody({ vcpus: '0,3', memoryGb: '8', replicas: '3' }, now)).toEqual({ vcpus: 0.3, memory_gb: 8, replicas: 3 });
        expect(railwayResizeBody({ vcpus: '', memoryGb: ' ', replicas: 'abc' }, now)).toEqual({});
        // Nothing known yet: whatever is typed is a change.
        expect(railwayResizeBody({ vcpus: '1', memoryGb: '', replicas: '2' }, { vcpus: null, memoryGb: null, replicas: null })).toEqual({ vcpus: 1, replicas: 2 });
        // The server says what's wrong with a number out of bounds or a part of a replica.
        expect(railwayResizeBody({ vcpus: '64', memoryGb: '4', replicas: '1.5' }, now)).toEqual({ vcpus: 64, replicas: 1.5 });
        expect(RAILWAY_BOUNDS).toEqual(RailwayActions.BOUNDS);
    });

    it('shows a volume’s use in Railway’s GB of a thousand MB, and links a domain over HTTPS unless it says otherwise', () => {
        expect(railwayVolumeUse({ mountPath: '/data', sizeMb: 5_000, usedMb: 1_250 })).toEqual({ used: 1.25 * 1024 ** 3, size: 5 * 1024 ** 3, percent: 25 });
        expect(bytesLabel(railwayMbBytes(5_000)!)).toBe('5 GB');
        expect(railwayVolumeUse({ mountPath: '/data', sizeMb: null, usedMb: 500 })).toEqual({ used: 0.5 * 1024 ** 3, size: null, percent: null });
        expect(railwayVolumeUse({ mountPath: '/data', sizeMb: 0, usedMb: null })).toEqual({ used: null, size: null, percent: null });
        expect(['shop.up.railway.app', 'http://shop.example.com'].map(railwayDomainHref)).toEqual(['https://shop.up.railway.app', 'http://shop.example.com']);
    });

    it('says why an action failed: Railway’s words first, then the field’s, else a plain retry', () => {
        const fields = ['railway', 'action', 'deployment_id'];

        expect(railwayError({ deployment_id: 'Pick a deploy first.', railway: 'Railway didn’t answer.' }, fields)).toBe('Railway didn’t answer.');
        expect(railwayError({ deployment_id: 'Pick a deploy first.' }, fields)).toBe('Pick a deploy first.');
        expect(railwayError({ other: 'Something else.' }, ['railway'])).toBe('Something else.');
        expect(railwayError({}, ['railway'])).toBe('That didn’t work. Try again.');
    });
});

describe('a Railway service on the Services list', () => {
    it('says where in Railway it runs and what it has cost, in place of its kind', () => {
        expect(externalRowSubtitle({ provider: 'Railway', kind: 'app', railway: usage })).toBe(`Railway · shop / production · ${money(1.23, 'USD')} this period`);
        expect(externalRowSubtitle({ provider: null, kind: 'app', railway: { ...usage, cost: null } })).toBe('Railway · shop / production');
        expect(externalRowSubtitle({ provider: 'Cloudflare R2', kind: 'storage', railway: null })).toBe('Cloudflare R2 · Storage');
    });

    it('shows CPU and memory as shares of their limits, like a container’s of its machine, with both in the title', () => {
        expect(railwayCpu(usage)).toEqual({ percent: 3, label: '3%', title: '0.25 of 8 vCPU' });
        expect(railwayCpu({ cpu: 1.5, cpuLimit: null })).toEqual({ percent: null, label: '1.5 vCPU', title: '1.5 vCPU' });
        expect(railwayCpu({ cpu: null, cpuLimit: 8 })).toBeNull();
        expect([0.004, 0.125, 2.25, 32].map(vcpus)).toEqual(['0', '0.13', '2.3', '32']);
        expect(railwayMemory(usage)).toEqual({ used: 512 * 1024 ** 2, percent: 6.25, title: '512 MB of 8 GB' });
        expect(railwayMemory({ memoryBytes: 1024 ** 3, memoryLimitBytes: null })).toEqual({ used: 1024 ** 3, percent: 0, title: '1 GB' });
        expect(railwayMemory({ memoryBytes: null, memoryLimitBytes: 1024 ** 3 })).toBeNull();
    });
});

describe('the Railway card on the home page', () => {
    it('shows the bill so far, else the usage at list prices', () => {
        const cost = { current: 10.5, usage: 9.25, estimate: 30, currency: 'USD' as const, period: null };

        expect(railwaySpent(cost)).toEqual({ amount: 10.5, listPrices: false });
        expect(railwaySpent({ ...cost, current: null })).toEqual({ amount: 9.25, listPrices: true });
        expect(railwaySpent({ ...cost, current: null, usage: null })).toBeNull();
    });

    it('says what isn’t running, worst first, or that everything is', () => {
        expect(railwayStates({ services: 3, up: 3, down: 0, pending: 0, paused: 0 })).toEqual({ text: 'All running', dot: null });
        expect(railwayStates({ services: 8, up: 3, down: 2, pending: 1, paused: 1 })).toEqual({ text: '2 down · 1 deploying · 1 paused · 1 unknown', dot: 'red' });
        expect(railwayStates({ services: 2, up: 1, down: 0, pending: 1, paused: 0 })).toEqual({ text: '1 deploying', dot: 'blue' });
        expect(railwayStates({ services: 2, up: 1, down: 0, pending: 0, paused: 1 })).toEqual({ text: '1 paused', dot: null });
    });
});
