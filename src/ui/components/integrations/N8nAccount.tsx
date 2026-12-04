/** resources/js/components/integrations/N8nAccount.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import FilterPills from '@/ui/components/dash/FilterPills';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import CopyBlock from '@/ui/components/integrations/CopyBlock';
import type { N8nAccount as N8nAccountData, N8nAccountWorkflow } from '@/ui/components/integrations/n8n';
import { jsonRequest } from '@/ui/components/integrations/request';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import n8nRoutes from '@/ui/routes/workspace/integrations/n8n';
import type { Workspace } from '@/ui/types';

type Props = {
    account: N8nAccountData | undefined;
    integrationId: number;
    disabled?: boolean;
};

type Filter = 'all' | 'ready' | 'used';

function webhookLine(workflow: N8nAccountWorkflow): string {
    if (workflow.problem) return workflow.problem;
    if (!workflow.webhook) return '';

    return workflow.webhook.answers
        ? trans(':method webhook, answers when it finishes', { method: workflow.webhook.method ?? 'POST' })
        : trans(':method webhook, answers straight away', { method: workflow.webhook.method ?? 'POST' });
}

export default function N8nAccount({ account, integrationId, disabled = false }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const args = { workspace: page.props.workspace.slug, integration: integrationId };

    const [filter, setFilter] = useState<Filter>('all');
    const workflows = account?.workflows ?? [];
    const ready = workflows.filter((w) => w.webhook && !w.problem);
    const used = workflows.filter((w) => w.usedBy.length);
    const shown = filter === 'ready' ? ready : filter === 'used' ? used : workflows;
    const pills = [
        { value: 'all' as const, label: trans('All'), count: workflows.length },
        { value: 'ready' as const, label: trans('With a webhook'), count: ready.length },
        { value: 'used' as const, label: trans('Used here'), count: used.length },
    ];
    const meta = !account
        ? null
        : workflows.length === 1
          ? trans('1 workflow, :ready ServerOS can start', { ready: String(ready.length) })
          : trans(':count workflows, :ready ServerOS can start', { count: String(workflows.length), ready: String(ready.length) });

    const [activating, setActivating] = useState<string | null>(null);

    async function activate(workflow: N8nAccountWorkflow): Promise<void> {
        if (activating) return;
        setActivating(workflow.id);
        try {
            await jsonRequest(onWorkspace(n8nRoutes.activate({ ...args, workflow: workflow.id })).url, 'POST');
            toast.success(trans('Turned on :name in n8n.', { name: workflow.name }));
            router.reload({ only: ['account', 'usage', 'integration'] });
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setActivating(null);
        }
    }

    const [making, setMaking] = useState(false);
    const [sending, setSending] = useState(false);
    const [starterError, setStarterError] = useState<string | null>(null);

    useWatch(making, (open) => {
        if (open) setStarterError(null);
    });

    function makeStarter(): void {
        if (sending) return;
        setSending(true);
        setStarterError(null);
        router.post(
            onWorkspace(n8nRoutes.starter(args)).url,
            {},
            {
                preserveScroll: true,
                only: ['account', 'usage', 'dependents', 'flash'],
                onSuccess: () => setMaking(false),
                onError: (errors) => {
                    setStarterError(errors.starter ?? trans('That didn’t work. Try again.'));
                },
                onFinish: () => setSending(false),
            },
        );
    }

    const [example, setExample] = useState<string>('machines');
    const shownExample = account?.api.examples.find((e) => e.key === example) ?? account?.api.examples[0] ?? null;

    return (
        <>
            <DashTray
                icon="update-fill"
                title={trans('Workflows')}
                meta={meta}
                panelClass="py-0.5"
                actions={account && workflows.length ? <FilterPills value={filter} onValueChange={setFilter} options={pills} label={trans('Show')} className="max-sm:hidden" /> : undefined}
            >
                {account === undefined ? (
                    <div className="flex flex-col" role="status" aria-label={trans('Loading workflows')}>
                        {[1, 2, 3].map((n) => (
                            <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                                <span className="h-3 w-40 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                                <span className="h-3 w-24 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            </div>
                        ))}
                    </div>
                ) : (
                    <>
                        {account.error ? (
                            <p className="px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                                {account.error}
                            </p>
                        ) : null}
                        {shown.length ? (
                            <ul className="flex flex-col">
                                {shown.map((workflow) => {
                                    const line = webhookLine(workflow);
                                    return (
                                        <li key={workflow.id} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                            <div className="flex min-w-0 flex-1 flex-col gap-1">
                                                <a
                                                    href={workflow.href}
                                                    target="_blank"
                                                    rel="noopener"
                                                    className="flex min-w-0 items-center gap-1 text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary hover:underline"
                                                >
                                                    <span className="truncate">{workflow.name}</span>
                                                    <FilledIcon name="open-fill" size={12} className="shrink-0 text-fg-muted" />
                                                </a>
                                                {line ? (
                                                    <span className={cn('text-[12px]/4', workflow.problem && workflow.webhook ? 'text-status-pending' : 'text-fg-muted')}>{line}</span>
                                                ) : null}
                                                {workflow.usedBy.length ? (
                                                    <div className="flex flex-wrap gap-x-3 gap-y-1">
                                                        {workflow.usedBy.map((user) => (
                                                            <Link
                                                                key={user.id}
                                                                href={workspacePath(user.href)}
                                                                className="flex min-w-0 items-center gap-1.5 text-[12px]/4 text-fg-tertiary hover:text-fg-primary"
                                                            >
                                                                <FilledIcon name="branch-fill" size={12} className="text-fg-muted" />
                                                                <span className="truncate">{user.name}</span>
                                                                {!user.enabled ? <span className="text-fg-muted">{trans('(off)')}</span> : null}
                                                            </Link>
                                                        ))}
                                                    </div>
                                                ) : null}
                                            </div>
                                            {!workflow.active && workflow.webhook ? (
                                                <DashButton
                                                    size="sm"
                                                    label={trans('Turn on')}
                                                    loading={activating === workflow.id}
                                                    disabled={disabled}
                                                    onClick={() => void activate(workflow)}
                                                />
                                            ) : null}
                                            <StatusBadge status={workflow.active ? 'live' : 'stopped'} label={workflow.active ? trans('On') : trans('Off')} />
                                        </li>
                                    );
                                })}
                            </ul>
                        ) : !account.error ? (
                            <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">
                                {workflows.length
                                    ? trans('Nothing here matches.')
                                    : trans('No workflows in n8n yet. Make one that starts with a Webhook trigger, then pick it in a Run an n8n workflow step.')}
                            </p>
                        ) : null}
                    </>
                )}
            </DashTray>

            <DashTray
                icon="code-fill"
                title={trans('Call ServerOS from n8n')}
                actions={
                    account?.starter ? (
                        <DashButton size="sm" icon="open-fill" label={trans('Open the starter workflow')} href={account.starter.href} external />
                    ) : (
                        <DashButton variant="primary" size="sm" label={trans('Create a starter workflow in n8n')} disabled={!account || disabled} onClick={() => setMaking(true)} />
                    )
                }
            >
                {account ? (
                    <div className="flex flex-col gap-3.5 px-3.5 py-3">
                        <p className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                'n8n’s HTTP Request node calls the ServerOS API with an API key. Make one in Settings › API: read-only to look things up, or one that can make changes to run workflows and restart services. In n8n, keep it as a Header Auth credential named Authorization, with Bearer, a space and the key as its value.',
                            )}{' '}
                            <Link href={workspacePath(account.api.keysHref)} className="text-fg-secondary underline-offset-2 hover:underline">
                                {trans('Open Settings › API')}
                            </Link>
                        </p>

                        <div className="flex flex-col gap-1.5">
                            <span className="text-[12px]/4 font-medium text-fg-secondary">{trans('API address')}</span>
                            <CopyBlock text={account.api.baseUrl} label={trans('Copy the address')} />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center gap-2">
                                <span className="flex-1 text-[12px]/4 font-medium text-fg-secondary">{trans('HTTP Request nodes to paste into n8n')}</span>
                                <FilterPills value={example} onValueChange={setExample} options={account.api.examples.map((e) => ({ value: e.key, label: e.title }))} label={trans('Example')} />
                            </div>
                            {shownExample ? (
                                <>
                                    <p className="text-[12px]/4 text-fg-muted">
                                        {shownExample.description} {shownExample.access === 'read' ? trans('A read-only key is enough.') : ''}
                                    </p>
                                    <CopyBlock text={shownExample.json} label={trans('Copy the node')} />
                                    <p className="text-[12px]/4 text-fg-muted">
                                        {trans('Copy it, click an empty spot in an n8n workflow and paste. Then pick your ServerOS credential in the node.')}
                                    </p>
                                </>
                            ) : null}
                        </div>

                        {account.starter ? (
                            <div className="flex items-start gap-2 rounded-[8px] border-[0.5px] border-edge-tray-panel px-3 py-2.5 text-[12.5px]/[18px]">
                                <FilledIcon name="check" size={14} className="mt-0.5 shrink-0 text-status-live" />
                                <span className="flex min-w-0 flex-col gap-0.5">
                                    <span className="text-fg-secondary" suppressHydrationWarning>
                                        {trans('ServerOS made :name in n8n :when.', { name: account.starter.name, when: timeAgo(account.starter.at) })}
                                    </span>
                                    <span className="text-fg-muted" suppressHydrationWarning>
                                        {account.starter.key
                                            ? account.starter.key.lastUsedAt
                                                ? trans('It calls ServerOS with the read-only key :name (:prefix…), last used :when.', {
                                                      name: account.starter.key.name,
                                                      prefix: account.starter.key.prefix,
                                                      when: timeAgo(account.starter.key.lastUsedAt),
                                                  })
                                                : trans('It calls ServerOS with the read-only key :name (:prefix…), not used yet. It’s off until you run it.', {
                                                      name: account.starter.key.name,
                                                      prefix: account.starter.key.prefix,
                                                  })
                                            : account.starter.credential
                                              ? trans('Its API key was revoked. Make a new key in Settings › API and put it in the credential.')
                                              : trans('Add a Header Auth credential with a ServerOS API key to its HTTP Request node.')}
                                    </span>
                                    <button
                                        type="button"
                                        className="self-start text-fg-tertiary underline-offset-2 hover:text-fg-primary hover:underline disabled:opacity-50"
                                        disabled={disabled}
                                        onClick={() => setMaking(true)}
                                    >
                                        {trans('Make another one')}
                                    </button>
                                </span>
                            </div>
                        ) : null}
                    </div>
                ) : null}
            </DashTray>

            <Dialog open={making} onOpenChange={setMaking}>
                <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[480px]">
                    <div className="flex flex-col gap-0.5 px-5 pt-[18px] pb-4">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em]">{trans('Create a starter workflow in n8n')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                'ServerOS makes a read-only API key for you, keeps it in n8n as a Header Auth credential, and makes a workflow that lists your machines with it. The workflow stays off until you run it.',
                            )}
                        </DialogDescription>
                    </div>
                    <div className="flex flex-col gap-2 px-5 pb-[18px]">
                        {account?.starter?.key ? <p className="text-[12.5px]/[18px] text-fg-muted">{trans('The key of the starter workflow made before is revoked once the new one is made.')}</p> : null}
                        {starterError ? (
                            <p className="text-[12.5px]/[18px] text-status-down" role="alert">
                                {starterError}
                            </p>
                        ) : null}
                    </div>
                    <div className="flex justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                        <DashButton label={trans('Cancel')} onClick={() => setMaking(false)} />
                        <DashButton variant="primary" label={trans('Create it')} loading={sending} onClick={makeStarter} />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
