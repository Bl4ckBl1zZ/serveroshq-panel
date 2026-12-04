import { describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { db } from '@/server/db';
import { json, back } from '@/server/http';
import { inertia, Inertia } from '@/server/http/inertia';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { now } from '@/server/laravel/clock';
import {
    AssertableJson,
    assertDatabaseCount,
    assertDatabaseHas,
    assertDatabaseMissing,
    get,
    getJson,
    pestLabel,
    post,
    postJson,
    testRoute,
    travel,
    travelTo,
    withHeaders,
    withoutDefer,
} from '@tests/harness';

describe('AssertableJson', () => {
    const data = { name: 'web', tags: ['a', 'b'], machine: { id: 1, online: true, meta: {} } };

    it('passes when every property in a scope is interacted with', () => {
        AssertableJson.fromArray(data)
            .where('name', 'web')
            .has('tags', 2)
            .has('machine', (m) => m.where('id', 1).where('online', true).where('meta', []));
    });

    it('fails on unexpected properties unless etc() is called', () => {
        expect(() => AssertableJson.fromArray(data).has('machine', (m) => m.where('id', 1))).toThrow(/Unexpected properties were found in scope \[machine\]/);
        AssertableJson.fromArray(data).has('machine', (m) => m.where('id', 1).etc());
    });

    it('compares like assertSame after ksort', () => {
        AssertableJson.fromArray({ a: { y: 1, x: 2 } }).where('a', { x: 2, y: 1 });
        expect(() => AssertableJson.fromArray({ a: 1 }).where('a', '1')).toThrow();
        expect(() => AssertableJson.fromArray({ a: 1 }).missing('a')).toThrow(/expected to be missing/);
    });

    it('scopes into the first element with has(key, count, callback)', () => {
        AssertableJson.fromArray({ list: [{ id: 1 }, { id: 2 }] }).has('list', 2, (first) => first.where('id', 1));
    });
});

describe('pest naming', () => {
    it('labels datasets like Pest', () => {
        expect(pestLabel(0, ['0 9 * * 1-5', 'every weekday at 09:00'])).toBe("('0 9 * * 1-5', 'every weekday at 09:00')");
        expect(pestLabel(0, ['CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H', 9.8])).toBe("('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/…:H/A:H', 9.8)");
        expect(pestLabel(0, ['::ffff:127.0.0.1', false])).toBe("('::ffff:127.0.0.1', false)");
        expect(pestLabel(0, ['*-*-* *:00/15:00', null])).toBe("('*-*-* *:00/15:00', null)");
        expect(pestLabel('netbird', [])).toBe('dataset "netbird"');
    });
});

describe('http client', () => {
    it('sends JSON and asserts on it', async () => {
        testRoute('post', 'test/echo', (req) => json({ got: req.input('name'), header: req.header('x-test') }, 201));
        (await withHeaders({ 'X-Test': 'yes' }).postJson('/test/echo', { name: 'web' }))
            .assertCreated()
            .assertJson({ got: 'web' })
            .assertJsonPath('header', 'yes')
            .assertExactJson({ got: 'web', header: 'yes' })
            .assertJson((j) => j.where('got', 'web').etc());
    });

    it('renders validation failures as 422 JSON or a redirect back with errors', async () => {
        testRoute('post', 'test/validate', () => {
            throw ValidationException.withMessages({ name: 'The name field is required.' });
        }, { middleware: ['web'] });
        (await postJson('/test/validate', {})).assertUnprocessable().assertJsonValidationErrors({ name: 'required' });
        (await post('/test/validate', {}, { Referer: 'https://serveros.test/form' })).assertRedirect('/form').assertSessionHasErrors('name');
    });

    it('flashes with redirects and keeps the session across requests', async () => {
        testRoute('post', 'test/flash', () => back().with('status', 'saved'), { middleware: ['web'] });
        testRoute('get', 'test/read', (req) => json({ status: req.session().get('status') ?? null }), { middleware: ['web'] });
        (await post('/test/flash', {}, { Referer: 'https://serveros.test/x' })).assertRedirect('/x').assertSessionHas('status', 'saved').assertSessionHasNoErrors();
        (await getJson('/test/read')).assertJson({ status: 'saved' });
        (await getJson('/test/read')).assertJson({ status: null });
    });

    it('renders Inertia pages with deferred and optional props', async () => {
        testRoute(
            'get',
            'test/page',
            () =>
                inertia('workspace/Machines', {
                    machines: () => [{ id: 1, name: 'web' }],
                    stats: Inertia.defer(() => ({ cpu: 3 })),
                    extra: Inertia.optional(() => 'x'),
                }),
            { middleware: ['web'] },
        );
        (await get('/test/page')).assertOk().assertInertia((page) =>
            page
                .component('workspace/Machines')
                .has('machines', 1, (m) => m.where('name', 'web').etc())
                .missing('stats')
                .missing('extra')
                .etc(),
        );
        withoutDefer();
        (await get('/test/page')).assertInertia((page) => page.where('stats.cpu', 3).etc());
        (await get('/test/page', { 'X-Inertia': 'true', 'X-Inertia-Partial-Component': 'workspace/Machines', 'X-Inertia-Partial-Data': 'extra' }))
            .assertOk()
            .assertHeader('x-inertia', 'true')
            .assertJsonPath('props.extra', 'x')
            .assertJsonMissingPath('props.machines');
    });

    it('answers 404 and 405 like Laravel', async () => {
        testRoute('post', 'test/only-post', () => json({}));
        (await get('/nothing-here-at-all')).assertNotFound();
        (await getJson('/test/only-post')).assertStatus(405);
    });
});

describe('database and time', () => {
    it('starts every test with a fresh migrated database', async () => {
        await assertDatabaseCount('users', 0);
        await db().insertInto('users').values({ name: 'Ada', email: 'ada@example.com', password: 'x', is_admin: false } as never).execute();
        await assertDatabaseHas('users', { email: 'ada@example.com', is_admin: false });
        await assertDatabaseMissing('users', { email: 'bob@example.com' });
        const row = await db().selectFrom('users').select(sql`count(*)`.as('n')).executeTakeFirst();
        expect(Number((row as { n: unknown }).n)).toBe(1);
    });

    it('is isolated from the previous test', async () => {
        await assertDatabaseCount('users', 0);
    });

    it('travels in time', () => {
        travelTo('2026-12-03 10:00:00');
        travel(5).minutes();
        expect(now().toDateTimeString()).toBe('2026-12-03 10:05:00');
    });
});
