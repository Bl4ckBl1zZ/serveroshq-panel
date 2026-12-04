/** resources/js/pages/workspace/SlackLink.vue */
import { useState } from 'react';
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import ViewingAsFrame from '@/ui/layouts/ViewingAsFrame';
import { trans } from '@/ui/lib/i18n';
import { Head, router } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import linkRoutes from '@/ui/routes/workspace/integrations/slack/link';

type Props = {
    workspace: { name: string; slug: string };
    integration: { id: number; label: string; team: string };
    token: string;
    state: 'ready' | 'expired' | 'done';
    slack: { name: string | null } | null;
    viewer: { name: string; email: string };
    replaces: string | null;
};

export default function SlackLink({ workspace, integration, token, state, slack, viewer, replaces }: Props) {
    const [busy, setBusy] = useState(false);
    const slackName = slack?.name ? `@${slack.name}` : null;

    function link(): void {
        if (busy) return;
        router.post(
            onWorkspace(
                linkRoutes.store({
                    workspace: workspace.slug,
                    integration: integration.id,
                    token,
                }),
            ).url,
            {},
            {
                preserveScroll: true,
                onStart: () => setBusy(true),
                onFinish: () => setBusy(false),
            },
        );
    }

    return (
        <>
            <Head title={trans('Link your Slack account')} />

            <main className="flex min-h-svh flex-col items-center justify-center gap-7 bg-surface-main px-4 py-10 font-ui text-fg-primary">
                <div className="flex items-center gap-2.5">
                    <span className="flex h-[18px] w-[15.93px] shrink-0 text-fg-primary" aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                    <span className="text-[15px]/5 font-medium tracking-[-0.005em] text-fg-primary">ServerOS</span>
                </div>

                <section
                    className="flex w-full max-w-[420px] flex-col gap-[18px] rounded-[14px] border-[0.5px] border-edge-control bg-surface-canvas px-6 pt-6 pb-[22px] shadow-[0_12px_32px_-12px_rgb(0_0_0/0.4),0_1px_2px_rgb(0_0_0/0.5)]"
                    aria-labelledby="slack-link-title"
                >
                    <div className="flex items-start gap-3">
                        <span
                            className="flex size-9 shrink-0 items-center justify-center rounded-[9px] border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] dark:border-[#424242] dark:bg-[#262626]"
                            aria-hidden="true"
                        >
                            <BrandLogo name="slack" size={20} />
                        </span>
                        <div className="flex min-w-0 flex-col gap-1">
                            <h1 id="slack-link-title" className="text-[18px]/[26px] font-medium tracking-[-0.015em] text-fg-primary">
                                {state === 'done' ? trans('Your Slack account is linked') : state === 'expired' ? trans('This link has run out') : trans('Link your Slack account')}
                            </h1>
                            <p className="text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">{trans('Signed in as :email', { email: viewer.email })}</p>
                        </div>
                    </div>

                    {state !== 'expired' ? (
                        <dl className="flex flex-col gap-2.5">
                            <div className="flex items-center gap-2">
                                <dt className="min-w-0 flex-1 text-[13px]/5 tracking-[-0.005em] text-fg-muted">{trans('Slack account')}</dt>
                                <dd className="truncate font-ui-mono text-[12px]/5">{slackName ?? '–'}</dd>
                            </div>
                            <div className="flex items-center gap-2">
                                <dt className="min-w-0 flex-1 text-[13px]/5 tracking-[-0.005em] text-fg-muted">{trans('In Slack')}</dt>
                                <dd className="truncate text-[13px]/5">{integration.team}</dd>
                            </div>
                            <div className="flex items-center gap-2">
                                <dt className="min-w-0 flex-1 text-[13px]/5 tracking-[-0.005em] text-fg-muted">{trans('Acts as')}</dt>
                                <dd className="truncate text-[13px]/5">{trans(':name in :workspace', { name: viewer.name, workspace: workspace.name })}</dd>
                            </div>
                        </dl>
                    ) : null}

                    <p className="rounded-[8px] border-[0.5px] border-edge-card px-3 py-2.5 text-[13px]/5 tracking-[-0.005em] text-fg-secondary">
                        {state === 'done' ? (
                            trans('Go back to Slack and press the button or type the command again. It runs as you now.')
                        ) : state === 'expired' ? (
                            trans('Links work once, for 30 minutes. Press the button in Slack again, or type /serveros status, for a new one.')
                        ) : (
                            <>
                                {trans('What this Slack account presses or types in Slack will run as you, with your role. Only link your own Slack account.')}
                                {replaces ? ' ' + trans('It replaces @:name, the Slack account you linked before.', { name: replaces }) : null}
                            </>
                        )}
                    </p>

                    {state === 'ready' ? <DashButton block variant="primary" label={trans('Link my Slack account')} loading={busy} onClick={link} /> : null}
                </section>
            </main>
        </>
    );
}

SlackLink.layout = ViewingAsFrame;
