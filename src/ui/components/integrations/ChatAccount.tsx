/** resources/js/components/integrations/ChatAccount.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { ChatPostRow, SlackAccount, TeamsAccount } from '@/ui/components/integrations/chat';
import { SelectMenu } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, useForm, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import channelRoutes from '@/ui/routes/workspace/integrations/channels';
import type { Workspace } from '@/ui/types';

type Props = {
    account: SlackAccount | TeamsAccount | undefined;
    integrationId: number;
    disabled?: boolean;
};

const tone: Record<ChatPostRow['state'], DashStatus> = {
    open: 'down',
    resolved: 'live',
    sent: 'live',
    failed: 'down',
};

function stateLabel(post: ChatPostRow): string {
    switch (post.state) {
        case 'open':
            return trans('Open');
        case 'resolved':
            return trans('Fixed');
        case 'failed':
            return trans('Failed');
        default:
            return trans('Posted');
    }
}

function slackOf(account: Props['account']): SlackAccount | null {
    return account?.kind === 'slack' ? account : null;
}

function teamsOf(account: Props['account']): TeamsAccount | null {
    return account?.kind === 'teams' ? account : null;
}

function slackValues(slack: SlackAccount | null): { alerts: string; deploys: string } {
    return { alerts: slack?.alerts?.id ?? '', deploys: slack?.deploys?.id ?? '' };
}

function teamsValues(teams: TeamsAccount | null): { alerts: boolean; deploys: boolean } {
    return { alerts: teams?.alerts ?? true, deploys: teams?.deploys ?? true };
}

const row = 'flex items-start justify-between gap-4 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0';
const rowTitle = 'text-[13px]/5 tracking-[-0.005em] text-fg-primary';
const rowHelp = 'text-[12px]/4 tracking-[-0.005em] text-fg-muted';

export default function ChatAccount({ account, integrationId, disabled = false }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const args = { workspace: page.props.workspace.slug, integration: integrationId };
    const slack = slackOf(account);
    const teams = teamsOf(account);

    const slackForm = useForm(slackValues(slack));
    const teamsForm = useForm(teamsValues(teams));

    useWatch(account, (next) => {
        const nextSlack = slackOf(next);
        const nextTeams = teamsOf(next);
        if (nextSlack) {
            const values = slackValues(nextSlack);
            slackForm.setDefaults(values);
            slackForm.setData(values);
        }
        if (nextTeams) {
            const values = teamsValues(nextTeams);
            teamsForm.setDefaults(values);
            teamsForm.setData(values);
        }
    });

    const form = slack ? slackForm : teamsForm;

    const channelOptions = [
        { value: '', label: trans('No channel') },
        ...(slack?.channels ?? []).map((channel) => ({ value: channel.id, label: `${channel.private ? '🔒 ' : '#'}${channel.name}` })),
    ];

    function outside(id: string): string | null {
        const channel = slack?.channels.find((c) => c.id === id);

        return channel && !channel.member ? channel.name : null;
    }

    function save(): void {
        const url = onWorkspace(channelRoutes.update(args)).url;
        if (slack) {
            slackForm.transform((data) => ({ alerts: data.alerts || null, deploys: data.deploys || null }));
            slackForm.put(url, { preserveScroll: true });
        } else {
            teamsForm.put(url, { preserveScroll: true });
        }
    }

    const [testing, setTesting] = useState(false);

    function sendTest(): void {
        router.post(
            onWorkspace(channelRoutes.test(args)).url,
            {},
            {
                preserveScroll: true,
                onStart: () => setTesting(true),
                onFinish: () => setTesting(false),
            },
        );
    }

    const [refreshing, setRefreshing] = useState(false);

    function refresh(): void {
        router.reload({
            only: ['account'],
            onStart: () => setRefreshing(true),
            onFinish: () => setRefreshing(false),
        });
    }

    const errors = form.errors as Record<string, string>;
    const firstError = Object.values(errors)[0] ?? null;

    const commands = slack
        ? [
              { text: `${slack.command} status`, help: trans('What’s down: machines, services and monitors') },
              { text: `${slack.command} machine web-1`, help: trans('How one machine is doing') },
              {
                  text: `${slack.command} deploy shop`,
                  help: trans('Deploys an app’s latest code once you confirm. Add “on web-1” when it runs on several machines.'),
              },
          ]
        : [];

    if (account === undefined) {
        return (
            <DashTray icon="sliders" title={trans('Where it posts')} panelClass="py-0.5">
                <div className="flex flex-col" role="status" aria-label={trans('Loading')}>
                    {[1, 2].map((n) => (
                        <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                            <span className="h-3 w-32 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            <span className="grow" />
                            <span className="h-6 w-44 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                        </div>
                    ))}
                </div>
            </DashTray>
        );
    }

    return (
        <>
            <DashTray
                icon="sliders"
                title={trans('Where it posts')}
                meta={slack ? slack.team : undefined}
                panelClass="py-0.5"
                actions={
                    <>
                        {slack ? <DashButton size="sm" icon="history" aria-label={trans('Look for channels again')} loading={refreshing} onClick={refresh} /> : null}
                        <DashButton size="sm" label={trans('Send a test')} loading={testing} disabled={disabled} onClick={sendTest} />
                    </>
                }
            >
                <form
                    className="flex flex-col"
                    onSubmit={(e) => {
                        e.preventDefault();
                        save();
                    }}
                >
                    {slack ? (
                        <>
                            {slack.channelsError ? (
                                <p className="px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                                    {slack.channelsError}
                                </p>
                            ) : null}
                            {(['alerts', 'deploys'] as const).map((purpose) => {
                                const away = outside(slackForm.data[purpose]);
                                return (
                                    <div key={purpose} className={row}>
                                        <span className="flex min-w-0 flex-col gap-0.5">
                                            <span className={rowTitle}>{purpose === 'alerts' ? trans('Alerts') : trans('Deploys')}</span>
                                            <span className={rowHelp}>
                                                {purpose === 'alerts'
                                                    ? trans('Each alert, with Check now, Restart and Mute 1 hour where they fit. A monitor or machine alert changes to fixed when it’s back.')
                                                    : trans('Each finished deploy, with a button to roll back to the version before. Failed deploys go here instead of to alerts.')}
                                            </span>
                                            {away ? (
                                                <span className="text-[12px]/4 text-status-pending">
                                                    {trans('The app isn’t in #:channel yet. Type /invite @ServerOS there, or posts won’t arrive.', { channel: away })}
                                                </span>
                                            ) : null}
                                        </span>
                                        <SelectMenu
                                            value={slackForm.data[purpose]}
                                            onValueChange={(value: string) => slackForm.setData(purpose, value)}
                                            className="ds-raised-button h-8 w-52 shrink-0 text-[13px]"
                                            options={channelOptions}
                                            placeholder={trans('No channel')}
                                            disabled={disabled}
                                        />
                                    </div>
                                );
                            })}
                        </>
                    ) : teams ? (
                        <>
                            <div className={row}>
                                <span className="flex min-w-0 flex-col gap-0.5">
                                    <span className={rowTitle}>{trans('Alerts')}</span>
                                    <span className={rowHelp}>
                                        {trans('A card for each alert, and a second card when a monitor or machine is fixed. Teams can’t change a card a workflow posted.')}
                                    </span>
                                </span>
                                <DashSwitch value={teamsForm.data.alerts} onValueChange={(value) => teamsForm.setData('alerts', value)} label={trans('Alerts')} disabled={disabled} />
                            </div>
                            <div className={row}>
                                <span className="flex min-w-0 flex-col gap-0.5">
                                    <span className={rowTitle}>{trans('Deploys')}</span>
                                    <span className={rowHelp}>{trans('A card for each finished deploy. Failed deploys come here instead of as alerts.')}</span>
                                </span>
                                <DashSwitch value={teamsForm.data.deploys} onValueChange={(value) => teamsForm.setData('deploys', value)} label={trans('Deploys')} disabled={disabled} />
                            </div>
                        </>
                    ) : null}

                    <div className="flex items-center gap-2.5 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5">
                        <span className={cn('min-w-0 flex-1 text-[12px]/4', firstError ? 'text-status-down' : 'text-fg-muted')} role={firstError ? 'alert' : undefined}>
                            {firstError ?? (form.isDirty ? trans('Not saved yet.') : trans('Saved.'))}
                        </span>
                        <DashButton type="submit" size="sm" variant="primary" label={trans('Save')} loading={form.processing} disabled={disabled || !form.isDirty} />
                    </div>
                </form>
            </DashTray>

            {slack ? (
                <DashTray icon="user-fill" title={trans('People')} meta={slack.people.length ? String(slack.people.length) : trans('Nobody linked yet')} panelClass="py-0.5">
                    <p className={cn('px-3.5 py-2.5 text-[12.5px]/[18px] text-fg-muted', slack.people.length && 'border-b-[0.5px] border-edge-tray-panel')}>
                        {slack.emailLinking
                            ? trans(
                                  'Buttons and commands run as the person who uses them. A Slack account whose email is a member’s verified email links itself the first time; anyone else gets a one-time link to sign in.',
                              )
                            : trans('Buttons and commands run as the person who uses them. The first time, Slack sends them a one-time link to sign in to ServerOS and link their account.')}
                    </p>
                    {slack.people.length ? (
                        <ul className="flex flex-col">
                            {slack.people.map((person) => (
                                <li key={person.id} className="flex min-w-0 items-center gap-2.5 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                    {person.avatar ? (
                                        // eslint-disable-next-line @next/next/no-img-element
                                        <img src={person.avatar} alt="" className="size-5 shrink-0 rounded-full object-cover" />
                                    ) : (
                                        <FilledIcon name="user-fill" size={16} className="shrink-0 text-fg-muted" />
                                    )}
                                    <span className="min-w-0 flex-1 truncate text-[13px]/5 text-fg-primary">{person.member}</span>
                                    <span className="truncate font-ui-mono text-[12px]/4 text-fg-tertiary">@{person.slack ?? '?'}</span>
                                    <span className="w-24 shrink-0 text-right text-[12px]/4 text-fg-muted max-sm:hidden" suppressHydrationWarning>
                                        {timeAgo(person.since)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </DashTray>
            ) : null}

            {slack ? (
                <DashTray icon="terminal-fill" title={slack.command} meta={trans('Only the person who types it sees the answer')} panelClass="py-0.5">
                    <ul className="flex flex-col">
                        {commands.map((command) => (
                            <li key={command.text} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                <code className="font-ui-mono text-[12px]/5 whitespace-nowrap text-fg-primary">{command.text}</code>
                                <span className="min-w-0 text-[12.5px]/[18px] text-fg-muted">{command.help}</span>
                            </li>
                        ))}
                    </ul>
                </DashTray>
            ) : null}

            <DashTray icon="activity-fill" title={trans('Recent posts')} meta={account.posts.length ? String(account.posts.length) : undefined} panelClass="py-0.5">
                {account.posts.length ? (
                    <ul className="flex flex-col">
                        {account.posts.map((post) => (
                            <li key={post.id} className="flex flex-col gap-1 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <span className="min-w-0 flex-1 truncate text-[13px]/5 text-fg-primary">{post.subject}</span>
                                    <span className="shrink-0 text-[12px]/4 text-fg-muted max-sm:hidden" suppressHydrationWarning>
                                        {timeAgo(post.at)}
                                    </span>
                                    <StatusBadge status={tone[post.state]} label={stateLabel(post)} />
                                    {post.url ? (
                                        <a href={post.url} target="_blank" rel="noopener" className="flex shrink-0 items-center gap-1 text-[12px]/4 text-fg-muted hover:text-fg-primary">
                                            {trans('Open in Slack')}
                                            <FilledIcon name="open-fill" size={12} />
                                        </a>
                                    ) : null}
                                </div>
                                {post.error ? <p className="text-[12px]/4 text-status-down">{post.error}</p> : null}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{trans('Nothing posted yet. Alerts and deploys show here as they go out, or send a test.')}</p>
                )}
            </DashTray>
        </>
    );
}
