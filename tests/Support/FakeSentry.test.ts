import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeSentry } from './FakeSentry';

const API = 'https://sentry.io/api/0/organizations/acme/';
const US = 'https://us.sentry.io/api/0/organizations/acme/';
const sentry = (token: string = FakeSentry.TOKEN) => Http.withToken(token);

afterEach(() => resetHttpFakes());

describe('FakeSentry', () => {
    test('answers the organization and its projects, on the US region too', async () => {
        const fake = FakeSentry.install();
        expect((await sentry().get(API)).json('links.regionUrl')).toBe('https://us.sentry.io');
        const projects = await sentry().get(US + 'projects/', { per_page: 100 });
        expect(projects.json('1.slug')).toBe('web');
        expect(fake.called()).toEqual(['GET organizations/acme', 'GET organizations/acme/projects']);
        expect(fake.calls[1].host).toBe('us.sentry.io');
        expect(fake.calls[1].query).toEqual({ per_page: '100' });
    });

    test('refuses a wrong token and another organization', async () => {
        FakeSentry.install();
        const refused = await sentry('nope').get(API);
        expect(refused.status()).toBe(401);
        expect(refused.json()).toEqual({ detail: 'Invalid token' });
        expect((await sentry().get('https://sentry.io/api/0/organizations/other/')).status()).toBe(404);
    });

    test('creates a release, then answers 208 and merges projects for the same version', async () => {
        const fake = FakeSentry.install();
        const created = await sentry().post(API + 'releases/', { version: 'v1.2/3', ref: 'abc', projects: ['api'] });
        expect(created.status()).toBe(201);
        expect(created.json()).toEqual({ version: 'v1.2/3', ref: 'abc', commits: [], projects: [{ id: '11', slug: 'api', newGroups: 0 }], deploys: [], dateReleased: null, newGroups: 0 });

        const again = await sentry().post(API + 'releases/', { version: 'v1.2/3', projects: ['api', 'web'] });
        expect(again.status()).toBe(208);
        expect(again.json('projects')).toEqual([
            { id: '11', slug: 'api', newGroups: 0 },
            { id: '12', slug: 'web', newGroups: 0 },
        ]);
        expect(fake.bodyOf('POST', 'organizations/acme/releases')).toEqual({ version: 'v1.2/3', projects: ['api', 'web'] });
    });

    test('finishes a release and adds deploys by its encoded version', async () => {
        const fake = FakeSentry.install();
        await sentry().post(API + 'releases/', { version: 'v1.2/3', projects: ['web'] });
        const encoded = encodeURIComponent('v1.2/3');
        expect((await sentry().put(API + `releases/${encoded}/`, { dateReleased: '2026-12-01T10:00:00Z' })).json('dateReleased')).toBe('2026-12-01T10:00:00Z');
        const deploy = await sentry().post(API + `releases/${encoded}/deploys/`, { environment: 'production' });
        expect(deploy.status()).toBe(201);
        expect(deploy.json()).toEqual({ id: '1', environment: 'production' });
        expect((await sentry().get(API + `releases/${encoded}/`)).json('deploys')).toEqual([{ environment: 'production' }]);
        expect(fake.releases['v1.2/3'].deploys).toHaveLength(1);
        expect((await sentry().get(API + 'releases/missing/')).status()).toBe(404);
    });

    test('rejects commits when told to', async () => {
        const fake = FakeSentry.install();
        fake.rejectCommits = true;
        const response = await sentry().post(API + 'releases/', { version: 'v2', commits: [{ id: 'abc' }] });
        expect(response.status()).toBe(400);
        expect(response.json()).toEqual({ commits: ['Unable to create commits for this repository.'] });
    });

    test('fails the next call before checking the token', async () => {
        const fake = FakeSentry.install();
        fake.failNext('post', 'organizations/acme/releases', 500);
        const failed = await sentry('nope').post(API + 'releases/', { version: 'v3' });
        expect(failed.status()).toBe(500);
        expect(failed.json()).toEqual({ detail: 'Internal Error' });
        expect(fake.releases).toEqual({});
    });
});
