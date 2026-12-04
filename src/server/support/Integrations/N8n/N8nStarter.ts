/**
 * App\Support\Integrations\N8n\N8nStarter: calling ServerOS from n8n: the API's address, two
 * HTTP Request nodes to paste into n8n, and a starter workflow ServerOS makes there through
 * the n8n API. The starter gets its own read-only API key, kept in n8n as a Header Auth
 * credential (never shown here), and stays inactive until someone runs it.
 */
import { MAX_KEYS } from '@/server/http/controllers/WorkspaceApiController';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import { McpToken, Scopes } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { rawurlencode } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { N8nWorkflows } from './N8nWorkflows';

type Row = Record<string, unknown>;

export interface N8nStarterRow {
    workflow: string;
    name: string;
    credential: string | null;
    key: number;
    at: string;
}

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);

function t(text: string, replace: Record<string, string | number> = {}): string {
    return __(text, replace);
}

export class N8nStarter {
    static readonly phpClass = 'App\\Support\\Integrations\\N8n\\N8nStarter';
    static readonly HTTP_NODE = 'n8n-nodes-base.httpRequest';
    static readonly HTTP_VERSION = 4.2;

    static make(): N8nStarter {
        return app.bound(N8nStarter.phpClass) ? app.make<N8nStarter>(N8nStarter.phpClass) : new N8nStarter();
    }

    static apiBase(): string {
        return String(config('app.url') ?? '').replace(/\/+$/, '') + '/api/v1';
    }

    static of(integration: Integration): N8nStarterRow | null {
        const starter = integration.setting('starter');
        if (!isRow(starter) || typeof starter.workflow !== 'string') return null;

        return {
            workflow: starter.workflow,
            name: String(starter.name ?? ''),
            credential: typeof starter.credential === 'string' ? starter.credential : null,
            key: Math.trunc(Number(starter.key ?? 0)) || 0,
            at: String(starter.at ?? now().toIso8601String()),
        };
    }

    /** The API key ServerOS made for the starter workflow, while it's still good. */
    static async key(integration: Integration): Promise<McpToken | null> {
        const starter = integration.setting('starter');
        const id = Math.trunc(Number((isRow(starter) ? starter.key : 0) ?? 0)) || 0;
        if (id === 0) return null;

        return McpToken.query().scope('active').whereKey(id).where('workspace_id', integration.workspace_id).where('audience', McpToken.API).first();
    }

    /** Two HTTP Request nodes, as n8n copies them, to paste into a workflow. */
    static async examples(workspace: Workspace): Promise<{ key: string; title: string; description: string; access: string; json: string }[]> {
        const base = N8nStarter.apiBase();
        const workflow = (await workspace.workflows().orderBy('name').first()) as Workflow | null;
        const auth = { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' };
        const node = (name: string, parameters: Row): string =>
            JSON.stringify(
                {
                    nodes: [{ parameters: { ...parameters, ...auth, options: {} }, name, type: N8nStarter.HTTP_NODE, typeVersion: N8nStarter.HTTP_VERSION, position: [0, 0] }],
                    connections: {},
                },
                null,
                4,
            );

        return [
            {
                key: 'machines',
                title: t('List your machines'),
                description: t('GET /machines answers with every machine, whether it’s online, and its CPU, memory and disk.'),
                access: 'read',
                json: node('List ServerOS machines', { url: `${base}/machines` }),
            },
            {
                key: 'run',
                title: workflow === null ? t('Run a ServerOS workflow') : t('Run :name', { name: workflow.name }),
                description: t('POST /workflows/{id}/runs runs a ServerOS workflow now, like its Run button. It needs a key that can make changes.'),
                access: 'write',
                json: node('Run a ServerOS workflow', {
                    method: 'POST',
                    url: base + '/workflows/' + (workflow === null ? '{workflow}' : workflow.id) + '/runs',
                    sendBody: true,
                    specifyBody: 'json',
                    jsonBody: '{"wait": 0}',
                }),
            },
        ];
    }

    /**
     * Makes the starter workflow in n8n: a read-only API key, a Header Auth credential
     * holding it, and an inactive workflow that lists the workspace's machines with it.
     * Without the right to make credentials, the workflow is made without one and the key
     * is revoked again. @throws IntegrationFailed|RuntimeException
     */
    async create(integration: Integration, user: User): Promise<{ name: string; href: string; credential: boolean }> {
        const workspace = (await integration.related<Workspace>('workspace'))!;
        const instance = N8nWorkflows.instance(integration);
        const client = N8nWorkflows.client(integration);
        const name = t('ServerOS: list machines');
        const credentialName = t('ServerOS API (:workspace)', { workspace: workspace.name });

        const old = await N8nStarter.key(integration);
        const keys = await McpToken.query().scope('active').where('workspace_id', workspace.id).where('user_id', user.id).where('audience', McpToken.API).count();
        if (keys >= MAX_KEYS && old?.user_id !== user.id) {
            throw new RuntimeException(t('You have :count API keys here. Revoke one you no longer use in Settings › API first.', { count: MAX_KEYS }));
        }
        const [key, secret] = await McpToken.issueKey(workspace, user, t('n8n starter workflow'), [Scopes.READ], McpToken.API);

        let credential: string | null = null;
        try {
            const made = await client.post('credentials', { name: credentialName, type: 'httpHeaderAuth', data: { name: 'Authorization', value: 'Bearer ' + secret } });
            credential = ['string', 'number', 'boolean'].includes(typeof made.id) ? String(made.id) : null;
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            if (e.reason !== IntegrationFailed.PERMISSION) {
                await key.revoke();
                throw e;
            }
        }
        if (credential === null) await key.revoke();

        let workflow: Row;
        try {
            workflow = await client.post('workflows', N8nStarter.workflow(name, credential === null ? null : { id: credential, name: credentialName }));
        } catch (e) {
            await key.revoke();
            if (e instanceof IntegrationFailed && credential !== null) {
                try {
                    await client.delete('credentials/' + rawurlencode(credential));
                } catch (gone) {
                    if (!(gone instanceof IntegrationFailed)) throw gone;
                }
            }
            throw e;
        }
        if (!['string', 'number', 'boolean'].includes(typeof workflow.id)) {
            throw new RuntimeException(t('n8n made the workflow but didn’t say where it is. Look for :name in n8n.', { name }));
        }
        const id = String(workflow.id);

        await old?.revoke();
        await integration
            .forceFill({
                settings: {
                    ...((integration.settings ?? {}) as Row),
                    starter: { workflow: id, name, credential, key: credential === null ? 0 : key.id, at: now().toIso8601String() },
                },
            })
            .save();
        await N8nWorkflows.forget(integration);

        if (credential !== null) {
            await Activity.record(workspace, 'api.key_create', key.name, null, null, { scopes: key.scopes });
        }
        await Activity.record(workspace, 'integration.n8n_starter', name, null, null, { account: integration.label, key: credential !== null });

        return { name, href: instance + '/workflow/' + rawurlencode(id), credential: credential !== null };
    }

    static workflow(name: string, credential: { id: string; name: string } | null): Row {
        const base = N8nStarter.apiBase();
        const http: Row = {
            id: Str.uuid(),
            name: 'List ServerOS machines',
            type: N8nStarter.HTTP_NODE,
            typeVersion: N8nStarter.HTTP_VERSION,
            position: [260, 0],
            parameters: { url: `${base}/machines`, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', options: {} },
        };
        if (credential !== null) http.credentials = { httpHeaderAuth: credential };

        return {
            name,
            nodes: [
                { id: Str.uuid(), name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0], parameters: {} },
                http,
                {
                    id: Str.uuid(),
                    name: 'About this workflow',
                    type: 'n8n-nodes-base.stickyNote',
                    typeVersion: 1,
                    position: [0, -260],
                    parameters: {
                        width: 520,
                        height: 200,
                        content: t(
                            '## Made by ServerOS\nIt lists your machines from the ServerOS API (:base). The key is read-only: make one that can make changes in Settings › API to run workflows or restart services.',
                            { base },
                        ),
                    },
                },
            ],
            connections: { Start: { main: [[{ node: 'List ServerOS machines', type: 'main', index: 0 }]] } },
            settings: { executionOrder: 'v1' },
        };
    }
}
