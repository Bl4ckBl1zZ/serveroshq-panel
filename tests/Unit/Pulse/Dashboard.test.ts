/**
 * The admin/pulse page (Laravel Pulse's dashboard, Livewire in PHP): who may open it (the
 * `pulse` middleware group: auth, verified, StaffTwoFactor, Gate viewPulse) and what its cards
 * show, the period and the cards' sort parameters. The Livewire routes are not in the registry.
 */
import { beforeEach, expect, test } from 'vitest';
import { allRoutes, routeByName } from '@/server/http/router';
import { isRoutePorted } from '@/server/http/handlers';
import { STAFF_TWO_FACTOR_MESSAGE } from '@/server/http/middleware/app/AccountGuard';
import { Pulse } from '@/server/support/Pulse/Pulse';
import { UserFactory } from '@tests/factories';
import { actingAs, get, route, travelTo } from '@tests/harness';
import type { User } from '@/server/models/User';

const NOW = '2026-12-03T10:00:37Z';
const T = Math.floor(new Date(NOW).getTime() / 1000);

beforeEach(() => {
    travelTo(new Date(NOW));
    Pulse.flush();
    Pulse.startRecording();
});

async function admin(): Promise<User> {
    return UserFactory.new().admin().create();
}

async function seed(user: User): Promise<void> {
    Pulse.record('slow_request', '["GET","\\/settings\\/profile","App\\\\Http\\\\Controllers\\\\Settings\\\\ProfileController@edit"]', 1500, T - 30).max().count();
    Pulse.record('slow_request', '["POST","\\/login","Closure"]', 1200, T - 20).max().count();
    Pulse.record('slow_request', '["POST","\\/login","Closure"]', 1100, T - 10).max().count();
    Pulse.record('user_request', String(user.id), null, T).count();
    Pulse.record('user_request', String(user.id), null, T - 1).count();
    Pulse.record('user_job', String(user.id), null, T).count();
    Pulse.record('exception', '["RuntimeException","app\\/Foo.php:12"]', T - 120, T - 120).max().count();
    Pulse.record('cache_hit', 'settings', null, T).count();
    Pulse.record('cache_miss', 'settings', null, T).count();
    Pulse.record('cache_hit', 'settings', null, T).count();
    Pulse.record('processed', 'database:default', null, T).count().onlyBuckets();
    Pulse.record('slow_job', 'App\\Jobs\\SendNtfy', 2400, T).max().count();
    Pulse.record('slow_query', '["select * from \\"users\\"","app\\/Models\\/User.php:9"]', 1300, T).max().count();
    Pulse.record('slow_outgoing_request', '["GET","https:\\/\\/api.example.com\\/x"]', 1800, T).max().count();
    Pulse.record('cpu', 'web-1', 40, T).avg().onlyBuckets();
    Pulse.record('memory', 'web-1', 1024, T).avg().onlyBuckets();
    Pulse.set('system', 'web-1', JSON.stringify({ name: 'web-1', cpu: 40, memory_used: 1024, memory_total: 2048, storage: [{ directory: '/', total: 1000, used: 400 }] }), T - 5);
    await Pulse.ingest();
}

test('guests are sent to sign in', async () => {
    (await get(route('pulse'))).assertRedirect(route('login'));
});

test('people who are not staff are refused', async () => {
    const user = await UserFactory.new().create();
    (await actingAs(user).get(route('pulse'))).assertForbidden();
});

test('staff without two-factor are told to turn it on first', async () => {
    const user = await admin();
    await user.forceFill({ two_factor_secret: null, two_factor_recovery_codes: null, two_factor_confirmed_at: null }).save();
    (await actingAs(user).get(route('pulse'))).assertRedirect(route('security.edit')).assertSessionHas('inertia.flash_data.toast.message', STAFF_TWO_FACTOR_MESSAGE);
});

test('the dashboard shows each card for the past hour', async () => {
    const user = await admin();
    await seed(user);

    const response = (await actingAs(user).get(route('pulse'))).assertOk();
    response.assertInertia((page) => page.component('admin/Pulse'));
    const props = response.inertiaPage().props as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

    expect(props.period).toBe('1_hour');
    expect(props.periodForHumans).toBe('hour');
    expect(props.servers).toHaveLength(1);
    expect(props.servers[0]).toMatchObject({ slug: 'web-1', name: 'web-1', cpu_current: 40, memory_current: 1024, memory_total: 2048, storage: [{ directory: '/', total: 1000, used: 400 }], recently_reported: true });
    expect(props.servers[0].cpu['2026-12-03 10:00:00']).toBe(40);
    expect(Object.keys(props.servers[0].cpu)).toHaveLength(60);

    expect(props.usage).toMatchObject({ usage: 'requests', sampleRate: 1, threshold: null });
    expect(props.usage.users).toEqual([{ key: String(user.id), user: { name: user.name, extra: user.email, avatar: expect.stringMatching(/^https:\/\/gravatar\.com\/avatar\/[0-9a-f]{64}\?d=mp$/) }, count: 2 }]);

    expect(Object.keys(props.queues.queues)).toEqual(['database:default']);
    expect(props.queues.queues['database:default'].processed['2026-12-03 10:00:00']).toBe(1);
    expect(props.queues.showConnection).toBe(false);

    expect(props.cache).toEqual({ all: { hits: 2, misses: 1 }, keys: [{ key: 'settings', hits: 2, misses: 1 }], sampleRate: 1 });

    expect(props.slowRequests).toEqual({
        orderBy: 'slowest',
        rows: [
            { method: 'GET', uri: '/settings/profile', action: 'App\\Http\\Controllers\\Settings\\ProfileController@edit', count: 1, slowest: 1500, threshold: 1000 },
            { method: 'POST', uri: '/login', action: 'Closure', count: 2, slowest: 1200, threshold: 1000 },
        ],
        sampleRate: 1,
        threshold: 1000,
    });
    expect(props.exceptions).toEqual({ orderBy: 'count', rows: [{ class: 'RuntimeException', location: 'app/Foo.php:12', latest: T - 120, latest_ago: '2m', count: 1 }], sampleRate: 1, threshold: null });
    expect(props.slowJobs.rows).toEqual([{ job: 'App\\Jobs\\SendNtfy', slowest: 2400, count: 1, threshold: 1000 }]);
    expect(props.slowQueries.rows).toEqual([{ sql: 'select * from "users"', location: 'app/Models/User.php:9', slowest: 1300, count: 1, threshold: 1000 }]);
    expect(props.slowOutgoingRequests.rows).toEqual([{ method: 'GET', uri: 'https://api.example.com/x', slowest: 1800, count: 1, threshold: 1000 }]);
});

test('the period and each card’s sort come from the query string', async () => {
    const user = await admin();
    await seed(user);
    Pulse.record('slow_request', '["GET","\\/old","Closure"]', 5000, T - 3 * 3600).max().count();
    await Pulse.ingest();

    const hour = (await actingAs(user).get(route('pulse'))).inertiaPage().props as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(hour.slowRequests.rows.map((r: { uri: string }) => r.uri)).toEqual(['/settings/profile', '/login']);

    const props = (await actingAs(user).get(`${route('pulse')}?period=6_hours&usage=jobs&slow-requests=count&exceptions=latest`)).inertiaPage().props as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(props.period).toBe('6_hours');
    expect(props.periodForHumans).toBe('6 hours');
    expect(props.slowRequests.orderBy).toBe('count');
    // Most often first; the two seen once tie, in whatever order the database groups them.
    const uris = props.slowRequests.rows.map((r: { uri: string }) => r.uri);
    expect(uris[0]).toBe('/login');
    expect(uris.slice(1).sort()).toEqual(['/old', '/settings/profile']);
    expect(props.usage.usage).toBe('jobs');
    expect(props.usage.users.map((u: { count: number }) => u.count)).toEqual([1]);
    expect(props.exceptions.orderBy).toBe('latest');
});

test('the 5 second poll reloads only the cards it asks for', async () => {
    const user = await admin();
    await seed(user);
    const first = (await actingAs(user).get(route('pulse'))).inertiaPage();
    const response = await actingAs(user)
        .withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Version': String(first.version ?? ''), 'X-Inertia-Partial-Component': 'admin/Pulse', 'X-Inertia-Partial-Data': 'exceptions,cache' })
        .get(route('pulse'));
    const props = response.assertOk().json('props') as Record<string, unknown>;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(['exceptions', 'cache']));
    expect(props).not.toHaveProperty('slowRequests');
    expect(props).not.toHaveProperty('servers');
});

test('the pulse route is ported and Livewire’s routes are not in the registry', async () => {
    const def = routeByName('pulse')!;
    expect(def.page).toBe('admin/Pulse');
    expect(def.middlewareResolved[0]).toBe('Laravel\\Sentinel\\Http\\Middleware\\SentinelMiddleware:pulse');
    expect(await isRoutePorted(def)).toBe(true);
    expect(allRoutes().filter((r) => r.uri.startsWith('livewire-') || r.action.startsWith('Livewire\\'))).toEqual([]);
});
