import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeGitLab } from './FakeGitLab';

const API = 'https://gitlab.com/api/v4';
const SHA = '2'.repeat(40);

const gl = (token: string = FakeGitLab.TOKEN) => Http.withHeaders({ 'PRIVATE-TOKEN': token });

afterEach(() => resetHttpFakes());

describe('FakeGitLab', () => {
    test('answers the user and the token scopes, and refuses an unknown token', async () => {
        const fake = FakeGitLab.install();

        expect((await gl().get(`${API}/user`)).json()).toEqual({ id: 7, username: 'liam', name: 'Liam' });
        expect((await gl().get(`${API}/personal_access_tokens/self`)).json('scopes')).toEqual(['read_api', 'read_repository']);
        expect((await gl(FakeGitLab.HOOKS_TOKEN).get(`${API}/personal_access_tokens/self`)).json('scopes')).toEqual(['api']);
        expect((await gl('glpat-nope').get(`${API}/user`)).json()).toEqual({ message: '401 Unauthorized' });
        expect((await Http.get(`${API}/user`)).status()).toBe(401);
        expect(fake.called('GET')).toEqual(['GET user', 'GET personal_access_tokens/self', 'GET personal_access_tokens/self', 'GET user', 'GET user']);
        expect(fake.calls[4].token).toBeNull();
        expect(fake.calls[0].host).toBe('gitlab.com');
    });

    test('lists projects without the private keys, paged', async () => {
        FakeGitLab.install()
            .project(11, 'acme/shop', {}, undefined, { last_activity_at: '2026-11-20T10:00:00Z' })
            .project(12, 'acme/tools/docs', {}, { trunk: SHA }, { visibility: 'internal' });

        const page = await gl().get(`${API}/projects`, { per_page: 1, page: 2 });

        expect(page.body()).toBe(
            '[{"id":12,"path_with_namespace":"acme\\/tools\\/docs","name_with_namespace":"acme \\/ tools \\/ docs","web_url":"https:\\/\\/gitlab.com\\/acme\\/tools\\/docs","default_branch":"trunk","visibility":"internal","last_activity_at":"2026-11-20T10:00:00.000Z","empty_repo":false,"archived":false}]',
        );
        expect((await Http.get(`${API}/projects`)).json()).toEqual([]);
    });

    test('reads a project, its branches, commits, tree and raw files by encoded path', async () => {
        const fake = FakeGitLab.install().project(11, 'Acme/Shop', { 'package.json': '{"name":"shop"}', 'docker/Dockerfile': 'FROM node', 'docker/compose.yml': 'x' }, { main: SHA, 'feature/x': '3'.repeat(40) });
        fake.title('acme/shop', SHA, 'Fix the login page');

        expect((await gl().get(`${API}/projects/acme%2Fshop`)).json('path_with_namespace')).toBe('Acme/Shop');
        expect((await gl().get(`${API}/projects/acme%2Fshop/repository/branches`)).json()).toEqual([
            { name: 'main', default: true, commit: { id: SHA } },
            { name: 'feature/x', default: false, commit: { id: '3'.repeat(40) } },
        ]);
        expect((await gl().get(`${API}/projects/acme%2Fshop/repository/commits/main`)).json()).toEqual({ id: SHA, short_id: '22222222', title: 'Fix the login page' });
        expect((await gl().get(`${API}/projects/acme%2Fshop/repository/commits/feature%2Fx`)).json('title')).toBe('Commit 3333333');
        expect((await gl().get(`${API}/projects/acme%2Fshop/repository/commits/nope`)).json()).toEqual({ message: '404 Commit Not Found' });

        expect((await gl().get(`${API}/projects/acme%2Fshop/repository/tree`)).json()).toEqual([
            { name: 'package.json', type: 'blob' },
            { name: 'docker', type: 'tree' },
        ]);
        expect((await gl().get(`${API}/projects/acme%2Fshop/repository/tree`, { path: 'docker' })).json('1')).toEqual({ name: 'compose.yml', type: 'blob' });

        const raw = await gl().get(`${API}/projects/acme%2Fshop/repository/files/docker%2FDockerfile/raw`, { ref: SHA });
        expect(raw.body()).toBe('FROM node');
        expect(raw.header('Content-Type')).toBe('text/plain');
        expect((await gl().get(`${API}/projects/acme%2Fshop/repository/files/nope/raw`)).json()).toEqual({ message: '404 File Not Found' });

        expect(fake.calls[3].path).toBe('projects/acme%2Fshop/repository/commits/feature%2Fx');
        expect(fake.called()).toContain('GET projects/acme%2Fshop/repository/files/docker%2FDockerfile/raw');
        expect(fake.calls[7].query).toEqual({ ref: SHA });
    });

    test('anonymous calls see only public projects', async () => {
        const fake = FakeGitLab.install()
            .project(21, 'oss/site', { 'index.html': '<h1>hi</h1>' }, undefined, { visibility: 'public' })
            .project(22, 'acme/secret', { 'index.html': '<h1>hi</h1>' });

        expect((await Http.get(`${API}/projects/oss%2Fsite`)).status()).toBe(200);
        expect((await Http.get(`${API}/projects/acme%2Fsecret`)).json()).toEqual({ message: '404 Project Not Found' });
        expect(fake.calls.map((c) => c.token).filter(Boolean)).toEqual([]);
    });

    test('creates, reads and deletes webhooks when the token has the api scope', async () => {
        const fake = FakeGitLab.install().project(11, 'acme/shop').project(12, 'acme/other');

        const refused = await gl().post(`${API}/projects/acme%2Fshop/hooks`, { url: 'https://panel.test/hook', token: 's3cret', push_events: true });
        expect(refused.status()).toBe(403);
        expect(refused.json('error')).toBe('insufficient_scope');

        const created = await gl(FakeGitLab.HOOKS_TOKEN).post(`${API}/projects/acme%2Fshop/hooks`, { url: 'https://panel.test/hook', token: 's3cret', push_events: true });
        expect(created.status()).toBe(201);
        expect(created.body()).toBe('{"id":300,"project_id":11,"url":"https:\\/\\/panel.test\\/hook","push_events":true,"alert_status":"executable"}');
        expect(fake.hooks[300].token).toBe('s3cret');

        expect((await gl().get(`${API}/projects/acme%2Fshop/hooks/300`)).json('id')).toBe(300);
        expect((await gl().get(`${API}/projects/acme%2Fother/hooks/300`)).status()).toBe(404);
        const deleted = await gl().delete(`${API}/projects/acme%2Fshop/hooks/300`);
        expect(deleted.status()).toBe(204);
        expect(deleted.body()).toBe('');
        expect(fake.hooks).toEqual({});
        expect(fake.bodyOf('POST', 'projects/acme%2Fshop/hooks')).toEqual({ url: 'https://panel.test/hook', token: 's3cret', push_events: true });
    });

    test('failNext fails the next call to a path once', async () => {
        const fake = FakeGitLab.install().project(11, 'acme/shop');
        fake.failNext('get', 'projects/acme%2Fshop', 500).failNext('GET', 'projects/acme%2Fshop', 429, { message: 'slow down' });

        expect((await gl().get(`${API}/projects/acme%2Fshop`)).json()).toEqual({ message: '500 Internal Server Error' });
        expect((await gl().get(`${API}/projects/acme%2Fshop`)).json()).toEqual({ message: 'slow down' });
        expect((await gl().get(`${API}/projects/acme%2Fshop`)).status()).toBe(200);
    });
});
