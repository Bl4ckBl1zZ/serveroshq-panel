/** resources/js/components/workspace/McpDialog.vue */
import { ArrowRight, Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import AiBrandIcon from '@/ui/components/workspace/AiBrandIcon';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import TickBox from '@/ui/components/workspace/TickBox';
import { useStepFrame } from '@/ui/composables/useStepFrame';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { MCP_CLIENTS } from '@/ui/lib/mcpClients';
import { SolarBug as Bug, SolarCopy as Copy, SolarDatabaseBackup as DatabaseBackup, SolarSparkles as Sparkles, SolarUserRoundCog as UserRoundCog } from '@/ui/lib/solarIcons';
import { Transition } from '@/ui/lib/transition';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import mcpTerms from '@/ui/routes/mcp-terms';
import settingsRoutes from '@/ui/routes/workspace/settings';
import type { SharedProps, Workspace } from '@/ui/types';

/** v-model:open → open / onOpenChange. */
export default function McpDialog({ open = false, onOpenChange }: { open?: boolean; onOpenChange?: (open: boolean) => void }) {
    const page = usePage<SharedProps & { workspace: Workspace }>();

    const mcpSettingsHref = onWorkspace(settingsRoutes.mcp(page.props.workspace.slug)).url;

    const accepted = !!page.props.auth.user?.mcp_terms_accepted_at;

    const [agreed, setAgreed] = useState(false);
    const [accepting, setAccepting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [stage, setStage] = useState<'terms' | 'setup'>(accepted ? 'setup' : 'terms');
    const [justAccepted, setJustAccepted] = useState(false);
    const advanceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    useWatch(open, (isOpen) => {
        clearTimeout(advanceTimer.current);

        if (isOpen) {
            setAgreed(false);
            setError(null);
            setJustAccepted(false);
            setStage(accepted ? 'setup' : 'terms');
        }
    });

    const { ref: stageInner, height: frameHeight, freeze, unfreeze } = useStepFrame();

    useEffect(() => () => clearTimeout(advanceTimer.current), []);

    function setOpen(value: boolean): void {
        onOpenChange?.(value);
    }

    function accept(): void {
        if (!agreed || accepting) {
            return;
        }

        router.post(
            mcpTerms.accept().url,
            { accepted: true },
            {
                preserveScroll: true,
                preserveState: true,
                only: ['auth'],
                onStart: () => setAccepting(true),
                onFinish: () => setAccepting(false),
                onSuccess: () => {
                    setJustAccepted(true);
                    advanceTimer.current = setTimeout(() => setStage('setup'), 650);
                },
                onError: (errors) => setError(errors.accepted ?? trans('Couldn’t save that. Try again.')),
            },
        );
    }

    const url = `${page.props.dashboardUrl}/${page.props.workspace.slug}/mcp`;
    const [copied, setCopied] = useState(false);

    async function copyUrl(): Promise<void> {
        try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {}
    }

    const risks = [
        {
            icon: UserRoundCog,
            title: trans('It acts as you'),
            body: trans('An agent has your role here, so it can stop services, redeploy or remove machines.'),
        },
        {
            icon: Bug,
            title: trans('It may cause issues'),
            body: trans('MCP is experimental. Actions can fail halfway or do the wrong thing, and you could lose data.'),
        },
        {
            icon: DatabaseBackup,
            title: trans('Start somewhere safe'),
            body: trans('Try it on a workspace you don’t mind wiping, and keep your own backups.'),
        },
    ];

    const CopyIcon = copied ? Check : Copy;

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="ds-modal top-[14%] translate-y-0 gap-0 overflow-hidden p-0 font-ui text-(--ds-text) sm:max-w-lg" showCloseButton={false}>
                <div className="flex h-12 items-center gap-2.5 border-b border-(--ds-border) px-4">
                    <Sparkles className="size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.5} aria-hidden="true" />
                    <DialogTitle className="text-sm font-medium">{' ' + trans('Connect your agent') + ' '}</DialogTitle>
                    <span className="rounded-full border border-(--ds-amber)/30 bg-(--ds-amber)/10 px-2 py-px text-[11px]/4 font-medium text-(--ds-amber)">{' ' + trans('Experimental') + ' '}</span>
                    <kbd className="ml-auto rounded-[5px] border border-(--ds-border-hover) px-1.25 py-px text-[11px]/3.5 text-(--ds-text-muted)" aria-hidden="true">
                        Esc
                    </kbd>
                </div>

                <div className="ds-step-frame" style={{ height: frameHeight }}>
                    <div ref={stageInner}>
                        <Transition name="ds-step" mode="out-in" onBeforeLeave={freeze} onBeforeEnter={unfreeze}>
                            {stage === 'terms' ? (
                                <form
                                    key="terms"
                                    onSubmit={(e) => {
                                        e.preventDefault();
                                        accept();
                                    }}
                                >
                                    <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto p-4">
                                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                            {' ' +
                                                trans(
                                                    'MCP lets an AI agent read and run your :name workspace: list machines, check services, deploy and roll back. Before you set it up, please read this.',
                                                    { name: page.props.workspace.name },
                                                ) +
                                                ' '}
                                        </DialogDescription>

                                        <ul className="overflow-hidden rounded-[10px] border border-(--ds-border) bg-(--ds-field)/50" aria-label={trans('Before you turn it on')}>
                                            {risks.map((risk) => (
                                                <li key={risk.title} className="flex gap-3 border-t border-(--ds-border) px-3.5 py-3 first:border-t-0">
                                                    <risk.icon className="mt-0.5 size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} aria-hidden="true" />
                                                    <div className="flex min-w-0 flex-col gap-0.5">
                                                        <p className="text-[13px]/5 font-medium">{risk.title}</p>
                                                        <p className="text-[13px]/5 text-(--ds-text-muted)">{risk.body}</p>
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>

                                        <label className="flex cursor-pointer items-start gap-2.5 px-0.5 text-[13px]/5 text-(--ds-text-secondary) select-none">
                                            <TickBox value={agreed} onValueChange={setAgreed} className="mt-0.5" />
                                            <span>{' ' + trans('I understand MCP is experimental, may cause data loss, and I accept the ServerOS MCP terms.') + ' '}</span>
                                        </label>
                                        <InputError message={error ?? undefined} />
                                    </div>

                                    <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                                        <AppButton size="sm" variant="quiet" onClick={() => setOpen(false)}>
                                            {' ' + trans('Not now') + ' '}
                                        </AppButton>
                                        <SubmitButton
                                            label={trans('Accept and continue')}
                                            busyLabel={trans('Saving…')}
                                            doneLabel={trans('Accepted')}
                                            processing={accepting}
                                            done={justAccepted}
                                            disabled={!agreed || justAccepted}
                                        />
                                    </div>
                                </form>
                            ) : (
                                <div key="setup">
                                    <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto p-4">
                                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                            {' ' +
                                                trans('Connect an agent to :name. Remember it’s experimental: keep it away from anything you can’t afford to lose.', {
                                                    name: page.props.workspace.name,
                                                }) +
                                                ' '}
                                        </DialogDescription>

                                        <div className="flex flex-col gap-1.5">
                                            <span className="text-xs/4 font-medium text-(--ds-text-muted)">{trans('Server URL')}</span>
                                            <div className="flex gap-2">
                                                <input
                                                    className="h-8 min-w-0 grow rounded-md border border-(--ds-border) bg-(--ds-code) px-2.5 font-ui-mono text-xs/5 text-(--ds-text-secondary)"
                                                    value={url}
                                                    readOnly
                                                    aria-label={trans('MCP server URL')}
                                                    onFocus={(e) => e.target.select()}
                                                />
                                                <AppButton size="sm" onClick={() => void copyUrl()}>
                                                    <CopyIcon className="size-3.5" strokeWidth={1.75} />
                                                    {copied ? trans('Copied') : trans('Copy')}
                                                </AppButton>
                                            </div>
                                        </div>

                                        <section aria-labelledby="mcp-apps" className="flex flex-col gap-2">
                                            <h3 id="mcp-apps" className="text-xs/4 font-medium text-(--ds-text-muted)">
                                                {' ' + trans('Works with') + ' '}
                                            </h3>
                                            <ul className="grid grid-cols-3 gap-2">
                                                {MCP_CLIENTS.map((client) => (
                                                    <li key={client.id} className="flex items-center gap-2 rounded-lg border border-(--ds-border) px-2.5 py-2 text-[12.5px]/4">
                                                        <AiBrandIcon brand={client.brand} className="size-4 shrink-0" />
                                                        <span className="truncate">{client.name}</span>
                                                    </li>
                                                ))}
                                            </ul>
                                            <p className="text-[13px]/5 text-(--ds-text-muted)">
                                                {' ' +
                                                    trans(
                                                        'Claude, ChatGPT, Cursor and VS Code sign in with OAuth: add the URL and approve the connection in ServerOS. For anything else, make an API key.',
                                                    ) +
                                                    ' '}
                                            </p>
                                        </section>
                                    </div>

                                    <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                                        <AppButton size="sm" variant="quiet" onClick={() => setOpen(false)}>
                                            {' ' + trans('Close') + ' '}
                                        </AppButton>
                                        <Link href={mcpSettingsHref} className={appButtonClasses('primary', 'sm')} onClick={() => setOpen(false)}>
                                            {' ' + trans('Set it up')}
                                            <ArrowRight className="size-3.5" />
                                        </Link>
                                    </div>
                                </div>
                            )}
                        </Transition>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
