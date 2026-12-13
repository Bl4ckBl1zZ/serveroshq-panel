import { describe, expect, it } from 'vitest';
import { freezeTime, travel } from '@/server/laravel/clock';
import { Browser, bodyJson, webRoute } from './support';

describe('throttle (ThrottlePerRoute)', () => {
    it('limits per route with X-RateLimit headers and a 429 carrying Retry-After', async () => {
        // The three requests must share a second for an exact 60-second Retry-After.
        freezeTime();
        webRoute('POST', 't/limited', () => 'ok', ['web', 'throttle:2,1'], { name: 't.limited' });
        webRoute('POST', 't/other', () => 'ok', ['web', 'throttle:2,1'], { name: 't.other' });
        const browser = new Browser();
        const first = await browser.post('/t/limited');
        expect(first.headers.get('x-ratelimit-limit')).toBe('2');
        expect(first.headers.get('x-ratelimit-remaining')).toBe('1');
        expect((await browser.post('/t/limited')).headers.get('x-ratelimit-remaining')).toBe('0');
        const refused = await browser.post('/t/limited', {}, { headers: { accept: 'application/json' } });
        expect(refused.status).toBe(429);
        expect(await bodyJson(refused)).toEqual({ message: 'Too Many Attempts.' });
        expect(refused.headers.get('retry-after')).toBe('60');
        expect(refused.headers.get('x-ratelimit-remaining')).toBe('0');
        // ThrottlePerRoute adds the route name to the key: another route has its own budget.
        expect((await browser.post('/t/other')).status).toBe(200);
        travel(61_000);
        expect((await browser.post('/t/limited')).status).toBe(200);
    });

    it('uses named limiters: login allows 5 a minute per email and address', async () => {
        webRoute('POST', 't/login', () => 'ok', ['web', 'throttle:login'], { name: 't.login' });
        const browser = new Browser();
        for (let i = 0; i < 5; i++) expect((await browser.post('/t/login', { email: 'Ada@Example.com' })).status).toBe(200);
        const refused = await browser.post('/t/login', { email: 'ada@example.com' }, { headers: { accept: 'application/json' } });
        expect(refused.status).toBe(429);
        expect((await browser.post('/t/login', { email: 'grace@example.com' })).status).toBe(200);
    });
});
