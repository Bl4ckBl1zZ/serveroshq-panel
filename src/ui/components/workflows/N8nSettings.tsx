/** resources/js/components/workflows/N8nSettings.vue */
import { useEffect, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import type { N8nWorkflow } from '@/ui/components/integrations/n8n';
import { jsonRequest } from '@/ui/components/integrations/request';
import { SelectMenu } from '@/ui/components/ui/select';
import { errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import n8nRoutes from '@/ui/routes/workspace/integrations/n8n';
import type { Workspace } from '@/ui/types';
import type { Options, WorkflowNode } from './kinds';
import { useEditorState, useWorkflowEditor } from './useWorkflowEditor';

const field = 'wf-field h-9 w-full px-3 text-[13px]/5';
const label = 'text-[12px]/5 font-[550] text-(--wf-muted)';
const hint = 'text-[12px]/4 text-(--wf-faint)';

type Loaded = Record<string, { list: N8nWorkflow[]; error: string | null }>;

export default function N8nSettings({ node, options }: { node: WorkflowNode; options: Options }) {
    const editor = useWorkflowEditor();
    const readOnly = useEditorState((s) => s.readOnly);
    const page = usePage<{ workspace: Workspace }>();

    function set(key: string, v: string | number | boolean | null): void {
        editor.setRule(node.id, key, v);
    }

    function value(key: string): string {
        const v = node.rules[key];

        return v === null || v === undefined ? '' : String(v);
    }

    const accounts = options.n8n ?? [];
    const account = accounts.find((a) => String(a.id) === value('integration'));

    const [loaded, setLoaded] = useState<Loaded>({});
    // Requests in flight per account, so one account's answer doesn't end another's spinner.
    const [pending, setPending] = useState<Record<string, number>>({});
    const setLoading = (id: string, on: boolean) => setPending((p) => ({ ...p, [id]: Math.max(0, (p[id] ?? 0) + (on ? 1 : -1)) }));

    async function load(id: string, fresh = false, known: Loaded = loaded): Promise<void> {
        if (!id || (known[id] && !fresh)) return;
        setLoading(id, true);
        try {
            const body = await jsonRequest<{ workflows: N8nWorkflow[]; error: string | null }>(
                onWorkspace(n8nRoutes.workflows({ workspace: page.props.workspace.slug, integration: Number(id) }, fresh ? { query: { fresh: 1 } } : undefined)).url,
            );
            setLoaded((l) => ({ ...l, [id]: { list: body.workflows, error: body.error } }));
        } catch (cause) {
            setLoaded((l) => ({ ...l, [id]: { list: [], error: errorMessage(cause) } }));
        } finally {
            setLoading(id, false);
        }
    }

    const integration = value('integration');
    const loading = (pending[integration] ?? 0) > 0;
    useEffect(() => {
        if (!integration) return;
        const timer = setTimeout(() => void load(integration), 0);

        return () => clearTimeout(timer);
        // Loads when the account changes (Vue's immediate watch).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [integration]);

    const accountKey = accounts.map((a) => a.id).join(',');
    useEffect(() => {
        const state = editor.getState();
        const rules = state.nodes.find((n) => n.id === node.id)?.rules;
        if (!rules?.integration && accounts.length === 1 && !state.readOnly) set('integration', String(accounts[0].id));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [accountKey]);

    const current = loaded[integration] ?? null;
    const workflows = current?.list ?? [];
    const chosen = workflows.find((w) => w.id === value('workflow')) ?? null;

    const workflowOptions = workflows.map((w) => ({
        value: w.id,
        label: w.name,
        hint: w.problem ? trans('Can’t be started') : w.active ? undefined : trans('Off'),
        disabled: !w.webhook,
    }));

    function chooseWorkflow(id: string): void {
        const found = workflows.find((w) => w.id === id);
        set('workflow', id);
        set('workflow_name', found?.name ?? '');
        set('node', '');
    }

    function chooseAccount(id: string): void {
        set('integration', id);
        set('workflow', '');
        set('workflow_name', '');
        set('node', '');
    }

    const [activating, setActivating] = useState(false);

    async function activate(): Promise<void> {
        const workflow = chosen;
        if (!workflow || activating) return;
        setActivating(true);
        try {
            await jsonRequest(onWorkspace(n8nRoutes.activate({ workspace: page.props.workspace.slug, integration: Number(integration), workflow: workflow.id })).url, 'POST');
            toast.success(trans('Turned on :name in n8n.', { name: workflow.name }));
            await load(integration, true);
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setActivating(false);
        }
    }

    const waits = [
        { value: 'no', label: trans('Don’t wait, go on once n8n has it') },
        { value: 'answer', label: trans('Wait for its answer, up to a minute') },
        { value: 'callback', label: trans('Wait until it calls back') },
    ];

    const bodyHint = trans('A JSON object, sent as input next to the trigger, machine, service and monitor. Later steps can use :placeholder from what n8n sends back.', { placeholder: '{{n8n.field}}' });

    return (
        <div className="flex flex-col gap-4">
            {!accounts.length ? (
                <p className={hint}>
                    {trans('Connect n8n first, then pick one of its workflows here.')}{' '}
                    <Link href={workspacePath('/integrations')} className="text-(--wf-text) underline-offset-2 hover:underline">
                        {trans('Open Integrations')}
                    </Link>
                </p>
            ) : (
                <>
                    {accounts.length > 1 ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('n8n account')}</span>
                            <SelectMenu
                                className={field}
                                value={integration}
                                disabled={readOnly}
                                placeholder={trans('Choose…')}
                                options={accounts.map((a) => ({ value: String(a.id), label: a.label, hint: a.failing ? trans('Needs a new key') : undefined }))}
                                onValueChange={(v) => chooseAccount(String(v))}
                            />
                        </label>
                    ) : null}
                    {account?.failing ? <span className="-mt-2 text-[12px]/4 text-(--ds-amber)">{trans('n8n stopped taking this account’s API key. Connect it again with a new one.')}</span> : null}

                    {integration ? (
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center gap-2">
                                <span className={cn(label, 'flex-1')}>{trans('Workflow')}</span>
                                <button type="button" className="text-[12px]/4 text-(--wf-faint) hover:text-(--wf-text) disabled:opacity-50" disabled={loading} onClick={() => void load(integration, true)}>
                                    {loading ? trans('Loading…') : trans('Refresh')}
                                </button>
                            </div>
                            <SelectMenu
                                className={field}
                                value={value('workflow')}
                                disabled={readOnly || loading}
                                placeholder={value('workflow_name') || (loading ? trans('Loading…') : trans('Choose…'))}
                                options={workflowOptions}
                                onValueChange={(v) => chooseWorkflow(String(v))}
                            />
                            {current?.error ? (
                                <span className="text-[12px]/4 text-(--ds-amber)">{current.error}</span>
                            ) : current && !workflows.length ? (
                                <span className={hint}>{trans('No workflows in n8n yet. Make one that starts with a Webhook trigger.')}</span>
                            ) : !value('workflow') ? (
                                <span className={hint}>{trans('It needs a Webhook trigger with the POST method. ServerOS sends what happened as JSON.')}</span>
                            ) : null}
                        </div>
                    ) : null}

                    {chosen ? (
                        <>
                            {chosen.problem ? (
                                <span className="-mt-2 text-[12px]/4 text-(--ds-amber)">{chosen.problem}</span>
                            ) : !chosen.active ? (
                                <div className="-mt-1 flex items-center gap-2">
                                    <span className="flex-1 text-[12px]/4 text-(--ds-amber)">{trans('It’s off in n8n, so its webhook doesn’t answer yet.')}</span>
                                    <DashButton size="sm" label={trans('Turn it on')} loading={activating} disabled={readOnly} onClick={() => void activate()} />
                                </div>
                            ) : null}
                            <a href={chosen.href} target="_blank" rel="noopener" className="-mt-2 text-[12px]/4 text-(--wf-faint) underline-offset-2 hover:text-(--wf-text) hover:underline">
                                {trans('Open it in n8n')}
                            </a>
                        </>
                    ) : null}

                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Then')}</span>
                        <SelectMenu className={field} value={value('wait') || 'no'} disabled={readOnly} options={waits} onValueChange={(v) => set('wait', String(v))} />
                        {value('wait') === 'answer' && chosen?.webhook && !chosen.webhook.answers ? (
                            <span className="text-[12px]/4 text-(--ds-amber)">
                                {trans('Its webhook answers straight away. To get its result, set the webhook’s Respond to When Last Node Finishes, or use a Respond to Webhook node.')}
                            </span>
                        ) : value('wait') === 'callback' ? (
                            <span className={hint}>{trans('n8n gets a callback_url. POST JSON to it with an HTTP Request node when the workflow is done; an "error" field fails this step.')}</span>
                        ) : null}
                    </label>

                    {value('wait') === 'callback' ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Give up after')}</span>
                            <SelectMenu
                                className={field}
                                value={Number(value('minutes') || '30')}
                                disabled={readOnly}
                                options={[5, 15, 30, 60, 120, 360, 1440].map((m) => ({
                                    value: m,
                                    label: m < 60 ? trans(':count minutes', { count: String(m) }) : m === 60 ? trans('1 hour') : trans(':count hours', { count: String(m / 60) }),
                                }))}
                                onValueChange={(v) => set('minutes', v)}
                            />
                        </label>
                    ) : null}

                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Extra input (optional)')}</span>
                        <textarea
                            className="wf-field min-h-16 w-full px-3 py-2 font-ui-mono text-[12px]/5"
                            value={value('body')}
                            disabled={readOnly}
                            placeholder='{"reason": "{{trigger}}"}'
                            spellCheck={false}
                            onChange={(e) => set('body', e.target.value)}
                        />
                        <span className={hint}>{bodyHint}</span>
                    </label>
                </>
            )}
        </div>
    );
}
