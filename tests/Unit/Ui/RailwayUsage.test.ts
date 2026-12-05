/**
 * How a service imported from Railway reads on the Services list (src/ui/components/externalServices/externalServices.ts)
 * and on the home page's Railway card (src/ui/components/home/home.ts).
 */
import { describe, expect, it } from 'vitest';
import { externalRowSubtitle, railwayCpu, railwayMemory, vcpus } from '@/ui/components/externalServices/externalServices';
import { railwaySpent, railwayStates } from '@/ui/components/home/home';
import { money } from '@/ui/components/integrations/integrations';

const usage = { cpu: 0.25, cpuLimit: 8, memoryBytes: 512 * 1024 ** 2, memoryLimitBytes: 8 * 1024 ** 3, cost: 1.23, at: null, project: 'shop', environment: 'production' };

describe('a Railway service on the Services list', () => {
    it('says where in Railway it runs and what it has cost, in place of its kind', () => {
        expect(externalRowSubtitle({ provider: 'Railway', kind: 'app', railway: usage })).toBe(`Railway · shop / production · ${money(1.23, 'USD')} this period`);
        expect(externalRowSubtitle({ provider: null, kind: 'app', railway: { ...usage, cost: null } })).toBe('Railway · shop / production');
        expect(externalRowSubtitle({ provider: 'Cloudflare R2', kind: 'storage', railway: null })).toBe('Cloudflare R2 · Storage');
    });

    it('shows CPU as a share of its limit, like a container’s share of its machine, with the vCPUs in the title', () => {
        expect(railwayCpu(usage)).toEqual({ percent: 3, label: '3%', title: '0.25 of 8 vCPU' });
        expect(railwayCpu({ cpu: 1.5, cpuLimit: null })).toEqual({ percent: null, label: '1.5 vCPU', title: '1.5 vCPU' });
        expect(railwayCpu({ cpu: null, cpuLimit: 8 })).toBeNull();
        expect([vcpus(0.004), vcpus(0.125), vcpus(2.25), vcpus(32)]).toEqual(['0', '0.13', '2.3', '32']);
    });

    it('shows the memory in use, its share of the limit, and both in the title', () => {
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
