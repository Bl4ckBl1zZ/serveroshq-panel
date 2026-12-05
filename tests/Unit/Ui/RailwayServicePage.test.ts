/**
 * The page of a service imported from Railway (src/ui/components/externalServices/railway.ts and
 * useRailwayActions.ts): how it words Railway's states, sizes and logs, what a size change
 * sends, and how often it reads Railway again. Also how a deploying Railway service reads on the
 * Services list and the home page (externalServices.ts).
 */
import { describe, expect, it } from 'vitest';
import { RailwayActions } from '@/server/support/Integrations/Railway/RailwayActions';
import { RailwayMetrics } from '@/server/support/Integrations/Railway/RailwayMetrics';
import { externalRowStatus, externalStatus } from '@/ui/components/externalServices/externalServices';
import {
    RAILWAY_BOUNDS,
    RAILWAY_HISTORY_EVERY,
    RAILWAY_POLL_DEPLOYING,
    RAILWAY_POLL_IDLE,
    RAILWAY_RANGES,
    railwayBytes,
    railwayDeploymentBadge,
    railwayDomainHref,
    railwayHistoryRefreshes,
    railwayLogKindFor,
    railwayLogsError,
    railwayLogTone,
    railwayMbBytes,
    railwayNetworkTitle,
    railwayNumber,
    railwayPollEvery,
    railwayPollProps,
    railwayRangeLabel,
    railwayResizeBody,
    railwaySizeLabel,
    railwayStatusWord,
    railwayVolumeUse,
} from '@/ui/components/externalServices/railway';
import type { RailwayDeploymentRow } from '@/ui/components/externalServices/railway';
import { railwayError } from '@/ui/components/externalServices/useRailwayActions';
import { bytesLabel } from '@/ui/components/machines/machineFormat';

const usage = { cpu: 0.25, cpuLimit: 8, memoryBytes: null, memoryLimitBytes: null, cost: null, at: null, project: 'shop', environment: 'production' };

function deployment(state: RailwayDeploymentRow['state'], status = 'SUCCESS'): Pick<RailwayDeploymentRow, 'state' | 'status'> {
    return { state, status };
}

describe('a Railway service that is deploying', () => {
    it('says so on the Services list and the home page, where a monitor’s first check says Checking', () => {
        expect(externalStatus('pending', true).label).toBe('Deploying');
        expect(externalStatus('pending').label).toBe('Checking');
        expect(externalRowStatus({ status: 'pending', railway: usage }).label).toBe('Deploying');
        expect(externalRowStatus({ status: 'pending', railway: null }).label).toBe('Checking');
        expect(externalRowStatus({ status: 'up', railway: usage })).toEqual(externalStatus('up'));
        expect(externalRowStatus({ status: 'down', railway: usage })).toEqual(externalStatus('down'));
    });
});

describe('reading Railway again', () => {
    it('every 10 seconds while the service or one of its deployments is on its way, else every minute', () => {
        const up = { details: { status: 'up' as const } };

        expect(railwayPollEvery(up, { list: [deployment('up')] })).toBe(RAILWAY_POLL_IDLE);
        expect(railwayPollEvery({ details: { status: 'pending' } }, { list: [] })).toBe(RAILWAY_POLL_DEPLOYING);
        expect(railwayPollEvery(up, { list: [deployment('up'), deployment('pending', 'BUILDING')] })).toBe(RAILWAY_POLL_DEPLOYING);
        // Still loading: nothing says it's deploying.
        expect(railwayPollEvery(undefined, undefined)).toBe(RAILWAY_POLL_IDLE);
        expect(railwayPollEvery({ details: null }, null)).toBe(RAILWAY_POLL_IDLE);
        expect(RAILWAY_POLL_DEPLOYING).toBe(10_000);
        expect(RAILWAY_POLL_IDLE).toBe(60_000);
        // Only what costs no Railway request, and the deployments while something deploys.
        expect(railwayPollProps(up, { list: [deployment('up')] })).toEqual(['service', 'railway']);
        expect(railwayPollProps({ details: { status: 'pending' } }, null)).toEqual(['service', 'railway', 'railwayDeployments']);
    });

    it('charts the short ranges again every five minutes, and leaves the long ones', () => {
        expect(RAILWAY_RANGES.filter(railwayHistoryRefreshes)).toEqual(['1h', '6h']);
        expect(RAILWAY_HISTORY_EVERY).toBe(300_000);
    });

    it('offers the server’s ranges, each named, and says what a network point adds up at each one’s sample rate', () => {
        expect(RAILWAY_RANGES.every((range) => RailwayMetrics.isRange(range))).toBe(true);
        expect(RAILWAY_RANGES).toHaveLength(Object.keys(RailwayMetrics.RANGES).length);
        expect(RAILWAY_RANGES.map(railwayRangeLabel)).toEqual(['last hour', 'last 6 hours', 'last 24 hours', 'last 7 days', 'last 30 days']);

        const per: Record<number, string> = { 30: 'Network per 30 seconds', 60: 'Network per minute', 240: 'Network per 4 minutes', 3_600: 'Network per hour', 14_400: 'Network per 4 hours' };
        for (const range of RAILWAY_RANGES) expect(railwayNetworkTitle(range), range).toBe(per[RailwayMetrics.RANGES[range].sampleRate]);
    });
});

describe('a Railway service’s deployments', () => {
    it('shows each state as a badge, a pending one as deploying and a stopped or replaced one as stopped', () => {
        expect(railwayDeploymentBadge('up')).toEqual({ status: 'live', label: 'Up' });
        expect(railwayDeploymentBadge('down')).toEqual({ status: 'down', label: 'Down' });
        expect(railwayDeploymentBadge('pending')).toEqual({ status: 'deploying', label: 'Deploying' });
        expect(railwayDeploymentBadge('paused')).toEqual({ status: 'stopped', label: 'Stopped' });
        expect(railwayDeploymentBadge('unknown')).toEqual({ status: 'stopped', label: 'Unknown' });
    });

    it('writes Railway’s own status as a word', () => {
        expect(['SUCCESS', 'NEEDS_APPROVAL', 'CRASHED', 'removed', ''].map(railwayStatusWord)).toEqual(['Success', 'Needs approval', 'Crashed', 'Removed', '']);
    });

    it('opens the build log of a deploy still building or one that failed, else the deploy log', () => {
        expect(['QUEUED', 'WAITING', 'INITIALIZING', 'BUILDING', 'FAILED'].map((status) => railwayLogKindFor({ status }))).toEqual(Array(5).fill('build'));
        expect(['DEPLOYING', 'SUCCESS', 'CRASHED', 'REMOVED', 'SLEEPING'].map((status) => railwayLogKindFor({ status }))).toEqual(Array(5).fill('deploy'));
    });

    it('colours a log line by its severity', () => {
        expect(['error', 'ERR', 'fatal', 'warn', 'Warning', 'debug', 'trace', 'info', null, 'notice'].map(railwayLogTone)).toEqual([
            'error',
            'error',
            'error',
            'warn',
            'warn',
            'debug',
            'debug',
            'info',
            'info',
            'info',
        ]);
    });

    it('says why a log couldn’t be read: Railway’s words, a deploy that isn’t there, or too many reads', () => {
        expect(railwayLogsError(422, { error: 'Railway didn’t answer.' })).toBe('Railway didn’t answer.');
        expect(railwayLogsError(422, { message: 'The given data was invalid.', errors: { kind: ['Pick build or deploy.'] } })).toBe('Pick build or deploy.');
        expect(railwayLogsError(404, { message: 'Not Found' })).toBe('Railway doesn’t list that deploy for this service any more. Refresh the page and try again.');
        expect(railwayLogsError(429, { message: 'Too Many Attempts.' })).toBe('Too many tries. Wait a minute, then try again.');
        expect(railwayLogsError(403, null)).toBe('You don’t have permission to do that in this workspace.');
    });
});

describe('a Railway service’s size', () => {
    it('says what each replica may use, Railway’s default when nothing is set, and nothing when unknown', () => {
        expect(railwaySizeLabel({ vcpus: 2, memoryGb: 4, override: true })).toBe('2 vCPU · 4 GB');
        expect(railwaySizeLabel({ vcpus: 0.5, memoryGb: 0.5, override: false })).toBe('0.5 vCPU · 512 MB');
        expect(railwaySizeLabel({ vcpus: 8, memoryGb: null, override: false })).toBe('8 vCPU · –');
        expect(railwaySizeLabel({ vcpus: null, memoryGb: null, override: false })).toBe('Railway’s default');
        expect(railwaySizeLabel({ vcpus: null, memoryGb: null, override: true })).toBeNull();
        expect(railwaySizeLabel(null)).toBeNull();
    });

    it('sends only what changed, as numbers, and leaves an empty field as it is', () => {
        const now = { vcpus: 2, memoryGb: 4, replicas: 1 };

        expect(railwayResizeBody({ vcpus: '2', memoryGb: '4', replicas: '1' }, now)).toEqual({});
        expect(railwayResizeBody({ vcpus: '2.5', memoryGb: '4', replicas: '1' }, now)).toEqual({ vcpus: 2.5 });
        expect(railwayResizeBody({ vcpus: '0,3', memoryGb: '8', replicas: '3' }, now)).toEqual({ vcpus: 0.3, memory_gb: 8, replicas: 3 });
        expect(railwayResizeBody({ vcpus: '', memoryGb: ' ', replicas: '' }, now)).toEqual({});
        // Nothing known yet: whatever is typed is a change.
        expect(railwayResizeBody({ vcpus: '1', memoryGb: '', replicas: '2' }, { vcpus: null, memoryGb: null, replicas: null })).toEqual({ vcpus: 1, replicas: 2 });
        // The server says what's wrong with a number out of bounds or a part of a replica.
        expect(railwayResizeBody({ vcpus: '64', memoryGb: '4', replicas: '1.5' }, now)).toEqual({ vcpus: 64, replicas: 1.5 });
    });

    it('reads a typed number, with a decimal comma too', () => {
        expect(['1', '0.25', '0,5', ' 2 ', '', 'abc'].map(railwayNumber)).toEqual([1, 0.25, 0.5, 2, null, null]);
    });

    it('accepts what the server accepts', () => {
        expect(RAILWAY_BOUNDS).toEqual(RailwayActions.BOUNDS);
    });
});

describe('a Railway service’s volumes, domains and readings', () => {
    it('shows a volume’s use as a share of its size, in Railway’s GB of a thousand MB', () => {
        expect(railwayVolumeUse({ mountPath: '/data', sizeMb: 5_000, usedMb: 1_250 })).toEqual({ used: 1.25 * 1024 ** 3, size: 5 * 1024 ** 3, percent: 25 });
        expect(bytesLabel(railwayMbBytes(5_000)!)).toBe('5 GB');
        expect(railwayVolumeUse({ mountPath: '/data', sizeMb: null, usedMb: 500 })).toEqual({ used: 0.5 * 1024 ** 3, size: null, percent: null });
        expect(railwayVolumeUse({ mountPath: '/data', sizeMb: 0, usedMb: null })).toEqual({ used: null, size: null, percent: null });
    });

    it('links a domain over HTTPS unless it says otherwise', () => {
        expect(railwayDomainHref('shop.up.railway.app')).toBe('https://shop.up.railway.app');
        expect(railwayDomainHref('http://shop.example.com')).toBe('http://shop.example.com');
    });

    it('counts Railway’s GB in units of 1024³ bytes', () => {
        expect(railwayBytes(0.5)).toBe(512 * 1024 ** 2);
        expect(railwayBytes(null)).toBeNull();
    });
});

describe('a Railway action that fails', () => {
    it('says Railway’s words first, then the field’s, else a plain retry', () => {
        expect(railwayError({ deployment_id: 'Pick a deploy first.', railway: 'Railway didn’t answer.' }, ['railway', 'action', 'deployment_id'])).toBe('Railway didn’t answer.');
        expect(railwayError({ deployment_id: 'Pick a deploy first.' }, ['railway', 'action', 'deployment_id'])).toBe('Pick a deploy first.');
        expect(railwayError({ other: 'Something else.' }, ['railway'])).toBe('Something else.');
        expect(railwayError({}, ['railway'])).toBe('That didn’t work. Try again.');
    });
});