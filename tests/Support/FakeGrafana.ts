/**
 * Mirrors tests/Support/FakeGrafana.php.
 *
 * A small stand-in for Grafana's HTTP API and Grafana Cloud's OTLP gateway,
 * so tests never call the real ones. It keeps data sources and dashboards,
 * takes OTLP pushes with Basic auth, records every call and can fail the
 * next call to a path.
 *
 *   const grafana = FakeGrafana.install();
 *   grafana.failNext('POST', 'dashboards/db', 500, { message: 'boom' });
 *   expect(grafana.called()).toEqual(['GET health', 'GET org']);
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface GrafanaCall {
    method: string;
    host: string;
    path: string;
    body: Json;
    auth: string | null;
}

function isEmpty(value: unknown): boolean {
    if (Array.isArray(value)) return value.length === 0;
    return value !== null && typeof value === 'object' && Object.keys(value).length === 0;
}

/** PHP `(array) $value`. */
function toArray(value: unknown): Json {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value;
    return [value];
}

function toStr(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

export class FakeGrafana {
    static readonly TOKEN = 'fake-grafana-service-account-token';

    static readonly OTLP_HOST = 'otlp-gateway-prod-eu-west-2.grafana.net';

    static readonly INSTANCE = '1234567';

    static readonly OTLP_TOKEN = 'fake-grafana-cloud-otlp-token-for-tests';

    org = 'Acme';

    version = '12.1.0';

    canListDataSources = true;

    dataSources: Json[] = [
        { id: 1, uid: 'grafanacloud-prom', name: 'grafanacloud-acme-prom', type: 'prometheus', isDefault: true },
        { id: 2, uid: 'grafanacloud-logs', name: 'grafanacloud-acme-logs', type: 'loki', isDefault: false },
        { id: 3, uid: 'own-prom', name: 'Office Prometheus', type: 'prometheus', isDefault: false },
    ];

    /** by uid */
    dashboards: Record<string, { dashboard: Json; version: number }> = {};

    calls: GrafanaCall[] = [];

    pushes: Json[] = [];

    private failures: Record<string, { status: number; body: Json }[]> = {};

    static install(hosts: string[] = ['acme.grafana.net', 'grafana.example.com'], strict = true): FakeGrafana {
        const fake = new FakeGrafana();
        if (strict) {
            Http.preventStrayRequests();
        }
        const routes: Record<string, (request: Request) => FakeResponse> = { [FakeGrafana.OTLP_HOST + '/otlp/*']: (request: Request) => fake.otlp(request) };
        for (const host of hosts) {
            routes[`${host}/api/*`] = (request: Request) => fake.api(request);
        }
        Http.fake(routes);

        return fake;
    }

    failNext(method: string, path: string, status: number, body: Json = []): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body });

        return this;
    }

    called(): string[] {
        return this.calls.map((call) => call.method + ' ' + call.path);
    }

    api(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = url.path.slice('/api/'.length);
        const method = request.method().toUpperCase();
        const body = request.data();
        const auth = request.header('Authorization')[0] ?? null;
        this.calls.push({ method, host: url.host, path, body: body !== null && typeof body === 'object' ? body : [], auth });

        const key = `${method} ${path}`;
        if ((this.failures[key] ?? []).length > 0) {
            const failure = this.failures[key].shift() as { status: number; body: Json };

            return Http.response(isEmpty(failure.body) ? [] : failure.body, failure.status);
        }
        if (path === 'health') {
            return Http.response({ commit: 'abc1234', database: 'ok', version: this.version });
        }
        if (auth !== 'Bearer ' + FakeGrafana.TOKEN) {
            return Http.response({ message: 'Invalid API key' }, 401);
        }

        if (method === 'GET' && path === 'org') {
            return Http.response({ id: 1, name: this.org });
        }
        if (method === 'GET' && path === 'datasources') {
            return this.canListDataSources
                ? Http.response(this.dataSources)
                : Http.response({ message: "You'll need additional permissions to perform this action. Permissions needed: datasources:read" }, 403);
        }
        if (method === 'POST' && path === 'dashboards/db') {
            return this.saveDashboard(toArray(body));
        }

        return Http.response({ message: 'Not found' }, 404);
    }

    otlp(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = url.path;
        const auth = request.header('Authorization')[0] ?? null;
        this.calls.push({ method: request.method().toUpperCase(), host: FakeGrafana.OTLP_HOST, path, body: [], auth });

        const key = 'POST ' + path;
        if ((this.failures[key] ?? []).length > 0) {
            const failure = this.failures[key].shift() as { status: number; body: Json };

            return Http.response(isEmpty(failure.body) ? [] : failure.body, failure.status);
        }
        if (path !== '/otlp/v1/metrics') {
            return Http.response('404 page not found', 404);
        }
        if (auth !== 'Basic ' + Buffer.from(FakeGrafana.INSTANCE + ':' + FakeGrafana.OTLP_TOKEN).toString('base64')) {
            return Http.response({ code: 16, message: 'authentication error: invalid authentication credentials' }, 401);
        }
        if (!toStr(request.header('Content-Type')[0] ?? '').startsWith('application/json')) {
            return Http.response({ message: 'unsupported content type' }, 415);
        }
        let pushed: Json = null;
        try {
            pushed = JSON.parse(request.body());
        } catch {
            pushed = null;
        }
        this.pushes.push(toArray(pushed));

        return Http.response([]);
    }

    private saveDashboard(body: Json): FakeResponse {
        const dashboard = toArray(body.dashboard ?? []);
        const uid = toStr(dashboard.uid ?? 'generated');
        if (Object.hasOwn(this.dashboards, uid) && (body.overwrite ?? false) !== true) {
            return Http.response({ message: 'The dashboard has been changed by someone else', status: 'version-mismatch' }, 412);
        }
        const version = (this.dashboards[uid]?.version ?? 0) + 1;
        this.dashboards[uid] = { dashboard, version };
        const slug = toStr(dashboard.title ?? 'dashboard')
            .replace(/[^A-Za-z0-9]+/g, '-')
            .toLowerCase();

        return Http.response({ id: 10, uid, url: `/d/${uid}/${slug}`, status: 'success', version, slug });
    }
}
