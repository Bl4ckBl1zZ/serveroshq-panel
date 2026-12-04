import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeGrafana } from './FakeGrafana';

const API = 'https://acme.grafana.net/api/';
const OTLP = `https://${FakeGrafana.OTLP_HOST}/otlp/v1/metrics`;
const grafana = (token: string = FakeGrafana.TOKEN) => Http.withToken(token);

afterEach(() => resetHttpFakes());

describe('FakeGrafana', () => {
    test('answers health without a token and the org with one', async () => {
        const fake = FakeGrafana.install();
        expect((await Http.get(API + 'health')).json()).toEqual({ commit: 'abc1234', database: 'ok', version: '12.1.0' });
        expect((await grafana().get('https://grafana.example.com/api/org')).json()).toEqual({ id: 1, name: 'Acme' });
        expect(fake.called()).toEqual(['GET health', 'GET org']);
        expect(fake.calls[1]).toMatchObject({ host: 'grafana.example.com', auth: 'Bearer ' + FakeGrafana.TOKEN });
    });

    test('refuses a wrong token', async () => {
        FakeGrafana.install();
        const response = await grafana('nope').get(API + 'org');
        expect(response.status()).toBe(401);
        expect(response.json()).toEqual({ message: 'Invalid API key' });
    });

    test('lists data sources unless it lacks the permission', async () => {
        const fake = FakeGrafana.install();
        expect((await grafana().get(API + 'datasources')).json('0.uid')).toBe('grafanacloud-prom');
        fake.canListDataSources = false;
        const denied = await grafana().get(API + 'datasources');
        expect(denied.status()).toBe(403);
        expect(denied.json('message')).toBe("You'll need additional permissions to perform this action. Permissions needed: datasources:read");
    });

    test('saves a dashboard, refuses a second save without overwrite and bumps the version with it', async () => {
        const fake = FakeGrafana.install();
        const saved = await grafana().post(API + 'dashboards/db', { dashboard: { uid: 'serveros', title: 'ServerOS: machines' } });
        expect(saved.json()).toEqual({ id: 10, uid: 'serveros', url: '/d/serveros/serveros-machines', status: 'success', version: 1, slug: 'serveros-machines' });
        expect((await grafana().post(API + 'dashboards/db', { dashboard: { uid: 'serveros' } })).status()).toBe(412);
        expect((await grafana().post(API + 'dashboards/db', { dashboard: { uid: 'serveros', title: 'x' }, overwrite: true })).json('version')).toBe(2);
        expect(fake.dashboards.serveros.version).toBe(2);
    });

    test('takes OTLP pushes with Basic auth and JSON', async () => {
        const fake = FakeGrafana.install();
        const ok = await Http.withBasicAuth(FakeGrafana.INSTANCE, FakeGrafana.OTLP_TOKEN).post(OTLP, { resourceMetrics: [] });
        expect(ok.status()).toBe(200);
        expect(ok.body()).toBe('[]');
        expect(fake.pushes).toEqual([{ resourceMetrics: [] }]);

        const bad = await Http.withBasicAuth(FakeGrafana.INSTANCE, 'nope').post(OTLP, {});
        expect(bad.status()).toBe(401);
        expect(bad.json('code')).toBe(16);

        const wrongType = await Http.withBasicAuth(FakeGrafana.INSTANCE, FakeGrafana.OTLP_TOKEN).withBody('x', 'application/x-protobuf').post(OTLP);
        expect(wrongType.status()).toBe(415);

        const missing = await Http.post(`https://${FakeGrafana.OTLP_HOST}/otlp/v1/traces`, {});
        expect(missing.body()).toBe('404 page not found');
    });

    test('fails the next call to a path, with an empty list body by default', async () => {
        const fake = FakeGrafana.install();
        fake.failNext('get', 'health', 502);
        const failed = await Http.get(API + 'health');
        expect(failed.status()).toBe(502);
        expect(failed.body()).toBe('[]');
        fake.failNext('POST', '/otlp/v1/metrics', 429, { message: 'slow down' });
        expect((await Http.post(OTLP, {})).json()).toEqual({ message: 'slow down' });
    });
});
