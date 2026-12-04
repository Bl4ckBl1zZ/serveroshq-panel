import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakePagerDuty } from './FakePagerDuty';

const URL = 'https://events.pagerduty.com/v2/enqueue';
const event = (action: string, dedup: string, key: string = FakePagerDuty.KEY) => Http.post(URL, { routing_key: key, event_action: action, dedup_key: dedup, payload: { summary: 'Down' } });

afterEach(() => resetHttpFakes());

describe('FakePagerDuty', () => {
    test('triggers and resolves by dedup key', async () => {
        const pagerDuty = FakePagerDuty.install();
        const triggered = await event('trigger', 'serveros:1:monitor:2');
        expect(triggered.status()).toBe(202);
        expect(triggered.json()).toEqual({ status: 'success', message: 'Event processed', dedup_key: 'serveros:1:monitor:2' });
        expect(Object.keys(pagerDuty.open)).toEqual(['serveros:1:monitor:2']);

        await event('resolve', 'serveros:1:monitor:2');
        expect(pagerDuty.open).toEqual({});
        expect(pagerDuty.sent()).toEqual(['trigger serveros:1:monitor:2', 'resolve serveros:1:monitor:2']);
    });

    test('refuses a wrong routing key', async () => {
        const pagerDuty = FakePagerDuty.install();
        const response = await event('trigger', 'x', 'nope');
        expect(response.status()).toBe(400);
        expect(response.json()).toEqual({ status: 'invalid event', message: 'Event object is invalid', errors: ['Invalid routing key'] });
        expect(pagerDuty.events).toHaveLength(1);
        expect(pagerDuty.open).toEqual({});
    });

    test('fails the next events, more than once when asked', async () => {
        const pagerDuty = FakePagerDuty.install();
        pagerDuty.failNext(500, [], 2);
        expect((await event('trigger', 'a')).json()).toEqual({ status: 'error', message: 'Internal error' });
        expect((await event('trigger', 'a')).status()).toBe(500);
        expect((await event('trigger', 'a')).status()).toBe(202);

        pagerDuty.failNext(429, { status: 'throttle event', message: 'Requests for this service are arriving too quickly.' });
        expect((await event('trigger', 'b')).json('status')).toBe('throttle event');
    });

    test('an event without a dedup key is kept as generated', async () => {
        const pagerDuty = FakePagerDuty.install();
        const response = await Http.post(URL, { routing_key: FakePagerDuty.KEY, event_action: 'trigger' });
        expect(response.json('dedup_key')).toBe('generated');
        expect(pagerDuty.sent()).toEqual(['trigger ']);
    });
});
