/**
 * App\Support\Integrations\N8n\N8nWorkflows: the n8n workflows of an account, and how each
 * one can be started from ServerOS: through the production URL of its Webhook trigger, read
 * from the workflow's nodes.
 */
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import type { Integration } from '@/server/models/Integration';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { rawurlencode } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { N8nClient } from './N8nClient';

type Row = Record<string, unknown>;

export interface N8nWebhook {
    node: string;
    path: string;
    url: string | null;
    method: string | null;
    answers: boolean;
    auth: string;
    problem: string | null;
}

export interface N8nListed {
    id: string;
    name: string;
    active: boolean;
    updatedAt: string | null;
    webhook: N8nWebhook | null;
    problem: string | null;
}

const BODY_METHODS = ['POST', 'PUT', 'PATCH'];
const CACHE_SECONDS = 60;

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);
/** PHP (string) of a scalar. */
const str = (value: unknown): string => (value === null || value === undefined || value === false ? '' : value === true ? '1' : String(value));

function t(text: string, replace: Record<string, string | number> = {}): string {
    return __(text, replace);
}

export class N8nWorkflows {
    static readonly phpClass = 'App\\Support\\Integrations\\N8n\\N8nWorkflows';
    static readonly NODE_TYPE = 'n8n-nodes-base.webhook';

    static make(): N8nWorkflows {
        return app.bound(N8nWorkflows.phpClass) ? app.make<N8nWorkflows>(N8nWorkflows.phpClass) : new N8nWorkflows();
    }

    static client(integration: Integration): N8nClient {
        return new N8nClient(N8nWorkflows.instance(integration), integration.credential('token'));
    }

    static instance(integration: Integration): string {
        return N8nClient.normalise(integration.credential('url')) ?? '';
    }

    /** Every workflow with its webhook, kept for a minute. @throws IntegrationFailed */
    async list(integration: Integration, fresh = false): Promise<N8nListed[]> {
        const key = `n8n:workflows:${integration.id}`;
        if (fresh) await Cache.forget(key);

        return Cache.remember<N8nListed[]>(key, CACHE_SECONDS, async () => {
            const instance = N8nWorkflows.instance(integration);
            const list = (await N8nWorkflows.client(integration).workflows()).map((workflow) => N8nWorkflows.describe(workflow, instance));
            list.sort((a, b) => {
                const hooks = Number(b.webhook !== null) - Number(a.webhook !== null);
                if (hooks !== 0) return hooks;
                const x = a.name.toLowerCase();
                const y = b.name.toLowerCase();

                return x === y ? 0 : x < y ? -1 : 1;
            });

            return list;
        });
    }

    static async forget(integration: Integration): Promise<void> {
        await Cache.forget(`n8n:workflows:${integration.id}`);
    }

    /** One workflow, read now. @throws IntegrationFailed */
    async find(integration: Integration, id: string, node: string | null = null): Promise<{ workflow: Row; listed: N8nListed }> {
        const workflow = await N8nWorkflows.client(integration).get('workflows/' + rawurlencode(id), { excludePinnedData: 'true' });

        return { workflow, listed: N8nWorkflows.describe(workflow, N8nWorkflows.instance(integration), node) };
    }

    /** Turns a workflow on, so its webhook's production URL answers. @throws IntegrationFailed */
    async activate(integration: Integration, id: string): Promise<void> {
        const client = N8nWorkflows.client(integration);
        try {
            await client.post('workflows/' + rawurlencode(id) + '/activate');
        } catch (e) {
            // Newer n8n calls it publishing; /activate is kept for older ones.
            if (!(e instanceof IntegrationFailed) || ![404, 405].includes(e.status ?? 0)) throw e;
            await client.post('workflows/' + rawurlencode(id) + '/publish');
        }
        await N8nWorkflows.forget(integration);
    }

    /** What a workflow is, from its JSON, and the webhook ServerOS would call. */
    static describe(workflow: Row, instance: string, node: string | null = null): N8nListed {
        const hooks = listOf(workflow.nodes).filter((n): n is Row => isRow(n) && n.type === N8nWorkflows.NODE_TYPE);
        const enabled = hooks.filter((n) => n.disabled !== true);
        const picked = node === null || node === '' ? (enabled[0] ?? null) : (enabled.find((n) => n.name === node) ?? null);

        const id = str(workflow.id);
        const webhook = picked !== null ? N8nWorkflows.webhook(picked, id, instance) : null;
        let problem: string | null;
        if (hooks.length === 0) problem = t('It doesn’t start with a Webhook trigger. Add one in n8n to start it from ServerOS.');
        else if (enabled.length === 0) problem = t('Its Webhook trigger is turned off in n8n.');
        else if (webhook === null) problem = t('Its Webhook node :name is gone.', { name: str(node) });
        else problem = webhook.problem;

        return {
            id,
            name: str(workflow.name).trim() || id,
            active: Boolean(workflow.active ?? false),
            updatedAt: typeof workflow.updatedAt === 'string' ? workflow.updatedAt : null,
            webhook,
            problem,
        };
    }

    /**
     * A Webhook node's production URL, the way n8n builds it: the path as typed (the node's
     * webhookId when it's empty), after /webhook/. A path with route parameters needs values
     * ServerOS doesn't have, so it isn't used.
     */
    static webhook(node: Row, workflowId: string, instance: string): N8nWebhook {
        const parameters = isRow(node.parameters) ? node.parameters : {};
        const raw = str(parameters.path).trim();
        const webhookId = typeof node.webhookId === 'string' ? node.webhookId : null;
        const dynamic = raw.startsWith(':') || raw.includes('/:');
        let path = raw.replace(/^\/+/, '');
        path = webhookId === null ? workflowId + '/' + str(node.name).toLowerCase() + '/' + path : path !== '' ? path : webhookId;

        const given = parameters.httpMethod ?? 'GET';
        const methods = (Array.isArray(given) ? given : isRow(given) ? Object.values(given) : [given]).map((m) => str(m).toUpperCase());
        const method = BODY_METHODS.find((m) => methods.includes(m)) ?? null;
        const auth = str(parameters.authentication ?? 'none');
        const respond = str(parameters.responseMode ?? 'onReceived');

        let problem: string | null = null;
        if (dynamic) problem = t('Its webhook path has a route parameter in it. Use a fixed path to start it from ServerOS.');
        else if (method === null) problem = t('Its webhook only takes :methods. Set its HTTP Method to POST.', { methods: methods.join(', ') });
        else if (auth !== 'none') problem = t('Its webhook asks for a login, which ServerOS can’t send. Set its Authentication to None and keep the long random path n8n made.');

        return {
            node: str(node.name ?? 'Webhook'),
            path,
            url: dynamic ? null : instance + '/webhook/' + path.split('/').map((p) => rawurlencode(p)).join('/'),
            method,
            answers: ['lastNode', 'responseNode', 'streaming'].includes(respond),
            auth,
            problem,
        };
    }

    /** The ServerOS workflows with a step that starts one of this account's n8n workflows. */
    static async users(workspace: Workspace, integration: Integration): Promise<{ id: number; name: string; enabled: boolean; n8n: string[] }[]> {
        const out: { id: number; name: string; enabled: boolean; n8n: string[] }[] = [];
        for (const workflow of (await workspace.workflows().orderBy('name').get()) as Workflow[]) {
            const graph = (workflow.graph ?? {}) as Row;
            const steps = listOf(graph.nodes).filter((n): n is Row => {
                if (!isRow(n) || n.kind !== 'n8n') return false;
                const rules = isRow(n.rules) ? n.rules : {};

                return Math.trunc(Number(rules.integration ?? 0)) === integration.id;
            });
            if (steps.length === 0) continue;
            const ids = steps.map((n) => str((isRow(n.rules) ? n.rules : {}).workflow ?? '')).filter((id) => id !== '' && id !== '0');
            out.push({ id: workflow.id, name: workflow.name, enabled: Boolean(workflow.enabled), n8n: [...new Set(ids)] });
        }

        return out;
    }
}
