/**
 * Mirrors tests/Support/FakeN8n.php.
 *
 * A small stand-in for n8n: its public API (/api/v1, X-N8N-API-KEY) and
 * the production URLs of its Webhook triggers, so tests never call a real
 * n8n. It keeps workflows and credentials, records every call and every
 * webhook delivery, answers webhooks as told, and can fail the next call
 * to a path.
 *
 *   const n8n = FakeN8n.install();
 *   const id = n8n.workflow('Deploy', { httpMethod: 'POST', path: 'deploy-hook' });
 *   n8n.answer('deploy-hook', 200, { ok: true });
 *   n8n.failNext('GET', 'workflows', 500, { message: 'boom' });
 *   expect(n8n.deliveries).toHaveLength(1);
 *
 * `workflow(name, null)` makes a workflow without a Webhook trigger; leaving `webhook`
 * out uses the PHP default trigger.
 */
import { type FakeResponse, Http, type Request, parseStr } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { now } from '@/server/laravel/clock';
import { boolval, intval, ltrim, strval } from '@/server/laravel/php';
import { type Json, arraySlice, base64Decode, base64Encode, has, isPhpArray, rawurldecode, toArray, zeroPad } from './support/phpFakeHelpers';

export interface N8nCall {
    method: string;
    host: string;
    path: string;
    query: Record<string, Json>;
    body: Json;
    key: string | null;
}

export interface N8nDelivery {
    method: string;
    path: string;
    body: Json;
}

export class FakeN8n {
    static readonly KEY = 'fake-n8n-api-key-for-tests';

    /** by id */
    workflows: Record<string, Record<string, Json>> = {};

    /** by id */
    credentials: Record<string, Record<string, Json>> = {};

    calls: N8nCall[] = [];

    deliveries: N8nDelivery[] = [];

    /** by webhook path */
    answers: Record<string, { status: number; body: Json }> = {};

    canMakeCredentials = true;

    legacyActivate = true;

    private failures: Record<string, { status: number; body: Json }[]> = {};

    private next = 1;

    static install(hosts: string[] = ['acme.app.n8n.cloud', 'n8n.example.com', '10.0.0.5:5678'], strict = true): FakeN8n {
        const fake = new FakeN8n();
        if (strict) {
            Http.preventStrayRequests();
        }
        const routes: Record<string, (request: Request) => FakeResponse> = {};
        for (const host of hosts) {
            routes[`${host}/api/v1/*`] = (request: Request) => fake.api(request);
            routes[`${host}/webhook/*`] = (request: Request) => fake.webhook(request);
        }
        Http.fake(routes);

        return fake;
    }

    /**
     * A workflow, with a Webhook trigger unless `webhook` is null.
     *
     * @param webhook the Webhook node's parameters
     * @param node more of the Webhook node
     */
    workflow(name: string, webhook: Record<string, Json> | null = { httpMethod: 'POST', path: 'deploy-hook' }, active = true, node: Record<string, Json> = {}): string {
        const id = 'wf' + zeroPad(this.next++, 6);
        const nodes: Record<string, Json>[] = [
            {
                id: 'n-set-' + id,
                name: 'Edit Fields',
                type: 'n8n-nodes-base.set',
                typeVersion: 3.4,
                position: [220, 0],
                parameters: [],
            },
        ];
        if (webhook !== null) {
            nodes.unshift({
                id: 'n-hook-' + id,
                name: 'Webhook',
                type: 'n8n-nodes-base.webhook',
                typeVersion: 2,
                position: [0, 0],
                webhookId: 'b2c3d4e5-0000-4000-8000-' + zeroPad(this.next, 12),
                parameters: webhook,
                ...node,
            });
        }
        this.workflows[id] = {
            id,
            name,
            active,
            createdAt: '2026-11-20T10:00:00.000Z',
            updatedAt: '2026-11-25T10:00:00.000Z',
            nodes,
            connections: {},
            settings: { executionOrder: 'v1' },
        };

        return id;
    }

    /** How a webhook answers. */
    answer(path: string, status: number, body: Json): this {
        this.answers[path] = { status, body };

        return this;
    }

    failNext(method: string, path: string, status: number, body: Json = []): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body });

        return this;
    }

    called(method: string | null = null): string[] {
        return this.calls.filter((call) => method === null || call.method === method).map((call) => call.method + ' ' + call.path);
    }

    bodyOf(method: string, path: string): Json | null {
        for (const call of [...this.calls].reverse()) {
            if (call.method === method && call.path === path) {
                return call.body;
            }
        }

        return null;
    }

    api(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = url.path.slice('/api/v1/'.length);
        const query = parseStr(url.query);
        const method = request.method().toUpperCase();
        const data = request.data();
        const body = isPhpArray(data) ? data : [];
        const key = request.header('X-N8N-API-KEY')[0] ?? null;
        this.calls.push({ method, host: url.host, path, query, body, key });

        const failure = (this.failures[`${method} ${path}`] ?? []).length > 0 ? this.failures[`${method} ${path}`].shift() : undefined;
        if (failure !== undefined) {
            return Http.response(failure.body, failure.status);
        }
        if (key !== FakeN8n.KEY) {
            return Http.response({ message: 'unauthorized' }, 401);
        }

        const segments = path.split('/');

        if (method === 'GET' && path === 'workflows') return this.list(query);
        if (method === 'GET' && segments[0] === 'workflows' && segments.length === 2) {
            return Object.hasOwn(this.workflows, segments[1]) ? Http.response(this.workflows[segments[1]]) : Http.response({ message: 'Not Found' }, 404);
        }
        if (method === 'POST' && segments[0] === 'workflows' && segments.length === 3 && ['activate', 'publish'].includes(segments[2])) {
            return this.activate(segments[1], segments[2]);
        }
        if (method === 'POST' && path === 'workflows') return this.createWorkflow(body);
        if (method === 'POST' && path === 'credentials') return this.createCredential(body);
        if (method === 'DELETE' && segments[0] === 'credentials' && segments.length === 2) return this.deleteCredential(segments[1]);

        return Http.response({ message: 'not found' }, 404);
    }

    webhook(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = rawurldecode(url.path.slice('/webhook/'.length));
        const method = request.method().toUpperCase();
        let body: Json = null;
        try {
            body = JSON.parse(request.body());
        } catch {
            body = null;
        }
        this.deliveries.push({ method, path, body: isPhpArray(body) ? body : [] });

        for (const workflow of Object.values(this.workflows)) {
            for (const node of workflow.nodes as Record<string, Json>[]) {
                if (node.type !== 'n8n-nodes-base.webhook' || boolval(node.disabled ?? false)) {
                    continue;
                }
                const trimmed = ltrim(strval(node.parameters?.path ?? ''), '/');
                const nodePath = trimmed !== '' && trimmed !== '0' ? trimmed : node.webhookId;
                const methods = toArray(node.parameters?.httpMethod ?? 'GET');
                if (nodePath === path && Object.values(methods).includes(method) && boolval(workflow.active)) {
                    const answer = this.answers[path] ?? { status: 200, body: { message: 'Workflow was started' } };

                    return Http.response(answer.body, answer.status);
                }
            }
        }

        return Http.response(
            { code: 404, message: `The requested webhook "${method} ${path}" is not registered.`, hint: 'The workflow must be active for a production URL to run successfully.' },
            404,
        );
    }

    private list(query: Record<string, Json>): FakeResponse {
        const limit = intval(query.limit ?? 100);
        const all = Object.values(this.workflows);
        const start = has(query, 'cursor') ? intval(base64Decode(strval(query.cursor))) : 0;
        const page = arraySlice(all, start, limit);
        const next = start + limit < all.length ? base64Encode(String(start + limit)) : null;

        return Http.response({ data: page, nextCursor: next });
    }

    private activate(id: string, how: string): FakeResponse {
        if (how === 'activate' && !this.legacyActivate) {
            return Http.response({ message: 'not found' }, 404);
        }
        if (!Object.hasOwn(this.workflows, id)) {
            return Http.response({ message: 'Not Found' }, 404);
        }
        this.workflows[id].active = true;

        return Http.response(this.workflows[id]);
    }

    private createWorkflow(body: Json): FakeResponse {
        for (const required of ['name', 'nodes', 'connections', 'settings']) {
            if (!Object.hasOwn(body, required)) {
                return Http.response({ message: `request/body must have required property '${required}'` }, 400);
            }
        }
        if (Object.hasOwn(body, 'active')) {
            return Http.response({ message: 'request/body/active is read-only' }, 400);
        }
        const id = 'wf' + zeroPad(this.next++, 6);
        this.workflows[id] = { ...body, id, active: false, createdAt: now().toIso8601ZuluString(), updatedAt: now().toIso8601ZuluString() };

        return Http.response(this.workflows[id]);
    }

    private createCredential(body: Json): FakeResponse {
        if (!this.canMakeCredentials) {
            return Http.response({ message: 'Forbidden' }, 403);
        }
        const id = 'cr' + this.next++;
        this.credentials[id] = { id, name: body.name ?? '', type: body.type ?? '', data: body.data ?? [] };

        return Http.response({ id, name: body.name ?? '', type: body.type ?? '', createdAt: now().toIso8601ZuluString(), updatedAt: now().toIso8601ZuluString() });
    }

    private deleteCredential(id: string): FakeResponse {
        delete this.credentials[id];

        return Http.response({ id });
    }
}
