import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { travelBack, travelTo } from '@/server/laravel/clock';
import { FakeN8n } from './FakeN8n';

const API = 'https://acme.app.n8n.cloud/api/v1';

const n8n = () => Http.withHeaders({ 'X-N8N-API-KEY': FakeN8n.KEY });

afterEach(() => {
    resetHttpFakes();
    travelBack();
});

describe('FakeN8n', () => {
    test('workflow() builds the PHP shape, webhook first', () => {
        const fake = new FakeN8n();
        const id = fake.workflow('Deploy alerts');
        const plain = fake.workflow('Nightly report', null, false);

        expect(id).toBe('wf000001');
        expect(plain).toBe('wf000002');
        expect(fake.workflows[id].nodes.map((n: { name: string }) => n.name)).toEqual(['Webhook', 'Edit Fields']);
        expect(fake.workflows[id].nodes[0].webhookId).toBe('b2c3d4e5-0000-4000-8000-000000000002');
        expect(fake.workflows[plain].nodes).toHaveLength(1);
        expect(fake.workflows[plain].active).toBe(false);
    });

    test('lists workflows with a cursor and records the call', async () => {
        const fake = FakeN8n.install();
        fake.workflow('A', null);
        fake.workflow('B', null);
        fake.workflow('C', null);

        const first = await n8n().get(`${API}/workflows`, { limit: 2, excludePinnedData: 'true' });
        expect(first.json('data').map((w: { name: string }) => w.name)).toEqual(['A', 'B']);
        expect(first.json('nextCursor')).toBe('Mg==');
        const second = await n8n().get(`${API}/workflows`, { limit: 2, cursor: 'Mg==' });
        expect(second.body()).toBe(
            '{"data":[{"id":"wf000003","name":"C","active":true,"createdAt":"2026-11-20T10:00:00.000Z","updatedAt":"2026-11-25T10:00:00.000Z","nodes":[{"id":"n-set-wf000003","name":"Edit Fields","type":"n8n-nodes-base.set","typeVersion":3.4,"position":[220,0],"parameters":[]}],"connections":{},"settings":{"executionOrder":"v1"}}],"nextCursor":null}',
        );

        expect(fake.called()).toEqual(['GET workflows', 'GET workflows']);
        expect(fake.calls[0]).toMatchObject({ host: 'acme.app.n8n.cloud', query: { limit: '2', excludePinnedData: 'true' }, key: FakeN8n.KEY });
    });

    test('gets, activates and publishes workflows', async () => {
        const fake = FakeN8n.install(['10.0.0.5:5678']);
        const id = fake.workflow('Deploy', undefined, false);

        expect((await n8n().get(`http://10.0.0.5:5678/api/v1/workflows/${id}`)).json('name')).toBe('Deploy');
        expect((await n8n().get('http://10.0.0.5:5678/api/v1/workflows/wf999999')).status()).toBe(404);
        fake.legacyActivate = false;
        expect((await n8n().post(`http://10.0.0.5:5678/api/v1/workflows/${id}/activate`)).json()).toEqual({ message: 'not found' });
        expect((await n8n().post(`http://10.0.0.5:5678/api/v1/workflows/${id}/publish`)).json('active')).toBe(true);
        expect(fake.calls[0].host).toBe('10.0.0.5');
    });

    test('creates workflows and credentials, stamped with now()', async () => {
        travelTo('2026-11-30T12:34:56Z');
        const fake = FakeN8n.install();

        const missing = await n8n().post(`${API}/workflows`, { name: 'X', nodes: [] });
        expect(missing.json()).toEqual({ message: "request/body must have required property 'connections'" });
        expect((await n8n().post(`${API}/workflows`, { name: 'X', nodes: [], connections: {}, settings: {}, active: true })).json('message')).toBe('request/body/active is read-only');

        const created = await n8n().post(`${API}/workflows`, { name: 'X', nodes: [], connections: {}, settings: {} });
        expect(created.json()).toEqual({ name: 'X', nodes: [], connections: {}, settings: {}, id: 'wf000001', active: false, createdAt: '2026-11-30T12:34:56Z', updatedAt: '2026-11-30T12:34:56Z' });

        const credential = await n8n().post(`${API}/credentials`, { name: 'ServerOS', type: 'httpHeaderAuth', data: { name: 'X-Token', value: 's' } });
        expect(credential.json('id')).toBe('cr2');
        expect(fake.credentials.cr2.data).toEqual({ name: 'X-Token', value: 's' });
        expect((await n8n().delete(`${API}/credentials/cr2`)).json()).toEqual({ id: 'cr2' });
        expect(fake.credentials).toEqual({});

        fake.canMakeCredentials = false;
        expect((await n8n().post(`${API}/credentials`, { name: 'Y' })).status()).toBe(403);
        expect(fake.bodyOf('POST', 'credentials')).toEqual({ name: 'Y' });
    });

    test('webhooks answer for active workflows and record the delivery', async () => {
        const fake = FakeN8n.install();
        fake.workflow('Deploy alerts', { httpMethod: ['GET', 'POST'], path: 'deploy', responseMode: 'lastNode' });
        fake.workflow('Decide', { httpMethod: 'POST', path: 'decide' });
        fake.workflow('Off', { httpMethod: 'POST', path: 'off' }, false);
        fake.answer('decide', 200, { restart: 'yes' });

        expect((await Http.post('https://acme.app.n8n.cloud/webhook/deploy', { event: 'deploy' })).json()).toEqual({ message: 'Workflow was started' });
        expect((await Http.post('https://acme.app.n8n.cloud/webhook/decide', {})).json()).toEqual({ restart: 'yes' });

        const off = await Http.post('https://acme.app.n8n.cloud/webhook/off', {});
        expect(off.status()).toBe(404);
        expect(off.body()).toBe('{"code":404,"message":"The requested webhook \\"POST off\\" is not registered.","hint":"The workflow must be active for a production URL to run successfully."}');
        expect(fake.deliveries[0]).toEqual({ method: 'POST', path: 'deploy', body: { event: 'deploy' } });
        expect(fake.deliveries).toHaveLength(3);
    });

    test('a wrong key is 401, failNext answers with its body once', async () => {
        const fake = FakeN8n.install();
        expect((await Http.get(`${API}/workflows`)).json()).toEqual({ message: 'unauthorized' });
        expect(fake.calls[0].key).toBeNull();

        fake.failNext('get', 'workflows', 500);
        const failed = await n8n().get(`${API}/workflows`);
        expect(failed.status()).toBe(500);
        expect(failed.body()).toBe('[]');
        expect((await n8n().get(`${API}/workflows`)).status()).toBe(200);
    });
});
