/**
 * route() writes URLs byte for byte as Laravel 13's RouteUrlGenerator does, for a path
 * parameter and a query value holding each printable ASCII character and two non-ASCII ones
 * (fixture from port/oracle/probes/route_encoding.php), on the server and in the browser.
 */
import { describe, expect, it } from 'vitest';
import { route } from '@/server/http/router';
import { encodeRouteParameter, rawurlencode } from '@/ui/lib/route';
import { testRoute } from '@tests/harness/routes';
import table from '../../fixtures/laravel/route_encoding.json';

describe('route() encoding', () => {
    it('matches Laravel on the server', () => {
        testRoute('GET', 'probe-encoding/{value}', () => null, { name: 'probe.encoding' });
        for (const { value, url } of table) {
            const key = value === 'a b' ? 'k y' : 'key';
            expect(route('probe.encoding', { value, q: value, [key]: 'v' }, false), JSON.stringify(value)).toBe(url);
        }
    });

    it('matches Laravel in the browser', () => {
        for (const { value, url } of table) {
            const key = value === 'a b' ? 'k y' : 'key';
            expect(`/probe-encoding/${encodeRouteParameter(value)}?q=${rawurlencode(value)}&${rawurlencode(key)}=v`, JSON.stringify(value)).toBe(url);
        }
    });
});
