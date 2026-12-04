/**
 * Helpers the integrations-devnet tests share (Cloudflare, Tailscale, OpenBao, GitLab,
 * Docker Hub, Sentry, n8n): Pest's loadDeferredProps() as the partial reloads the client
 * makes, and the gateway's finished-job envelope.
 */
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import type { Model } from '@/server/orm/Model';
import { actingAs, postJson, testClient, type TestResponse } from '@tests/harness';

type Row = Record<string, unknown>;

const PARTIAL = ['X-Inertia', 'X-Inertia-Partial-Component', 'X-Inertia-Partial-Data'];

/** A partial reload; the headers don't stay on the client for the test's next requests. */
async function partial(user: Model, url: string, component: string, keys: string[]): Promise<TestResponse> {
    try {
        return await actingAs(user).withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Partial-Component': component, 'X-Inertia-Partial-Data': keys.join(',') }).get(url);
    } finally {
        for (const name of PARTIAL) testClient().withoutHeader(name);
    }
}

/**
 * The page's props with its deferred props loaded, like `$page->loadDeferredProps(fn ...)`:
 * one partial reload per deferred group, as the client makes them.
 */
export async function withDeferred(user: Model, url: string, response: TestResponse): Promise<Row> {
    const page = response.inertiaPage() as { component: string; props: Row; deferredProps?: Record<string, string[]> };
    let props: Row = { ...page.props };
    for (const keys of Object.values(page.deferredProps ?? {})) {
        const reload = await partial(user, url, page.component, keys);
        props = { ...props, ...((reload.inertiaPage() as { props: Row }).props ?? {}) };
    }

    return props;
}

/**
 * The deferred props, like `$reload->toArray()['props']` inside loadDeferredProps. Under
 * withoutDefer() the harness sends them with the page, so they're read from it then.
 */
export async function deferredOnly(user: Model, url: string, response: TestResponse): Promise<Row> {
    const page = response.inertiaPage() as { component: string; props: Row; deferredProps?: Record<string, string[]> };
    const keys = Object.values(page.deferredProps ?? {}).flat();
    if (keys.length === 0) return page.props;
    const reload = await partial(user, url, page.component, keys);

    return (reload.inertiaPage() as { props: Row }).props ?? {};
}

/** A job_update envelope from the gateway, as the daemon reports a finished job. */
export async function finishJob(uid: string, payload: Row): Promise<TestResponse> {
    return (await postJson('/api/gateway/machines/' + uid + '/ingest', { envelopes: [{ v: 1, kind: 'job_update', payload }] }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();
}

/** Every request to .../commands, in order. */
export function commandRequests(): ClientRequest[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'));
}

/** `command.job` of every command sent. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function sentJobs(): Record<string, any>[] {
    return commandRequests().map((request) => JSON.parse(request.body()).command.job);
}
