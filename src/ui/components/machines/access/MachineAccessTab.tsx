/** resources/js/components/machines/access/MachineAccessTab.vue */
import { Ellipsis } from 'lucide-react';
import { useEffect, useState } from 'react';
import DashAvatar from '@/ui/components/dash/DashAvatar';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import activityRoutes from '@/ui/routes/workspace/activity';
import accessRoutes from '@/ui/routes/workspace/machines/access';
import { dayMonth, initials, rootLabel, shortFingerprint, sshCommand } from './access';
import type { AccessEvent, AccessPerson, MachineAccess } from './access';
import AddKeyDialog from './AddKeyDialog';
import GiveAccessDialog from './GiveAccessDialog';

type Props = {
    access: MachineAccess;
    workspaceSlug: string;
    workspaceName: string;
    machineId: number;
    machineName: string;
    className?: string;
    onTab?: (key: 'terminal') => void;
};

type Status = { text: string; tone: string; title?: string };

function reload(): void {
    router.reload({ only: ['access'] });
}

async function copy(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        toast.success(trans('Copied.'));
    } catch {
        toast.error(trans('Couldn’t copy. Select it and copy it yourself.'));
    }
}

function capitalise(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function when(iso: string): string {
    const date = new Date(iso);
    const today = new Date();
    if (date.toDateString() === today.toDateString()) {
        return date.toLocaleTimeString(undefined, {
            hour: '2-digit',
            minute: '2-digit',
        });
    }

    return capitalise(timeAgo(iso));
}

function status(person: AccessPerson): Status {
    if (person.error && person.state === 'active') {
        return {
            text: trans('Couldn’t remove'),
            tone: 'text-status-down',
            title: person.error,
        };
    }
    switch (person.state) {
        case 'requested':
            return {
                text: trans('Needs approval'),
                tone: 'text-status-pending',
                title: trans('Asked :time', {
                    time: timeAgo(person.requestedAt),
                }),
            };
        case 'waiting_key':
            return {
                text: trans('Waiting for key'),
                tone: 'text-status-pending',
            };
        case 'adding':
            return { text: trans('Adding…'), tone: 'text-status-deploying' };
        case 'removing':
            return { text: trans('Removing…'), tone: 'text-fg-muted' };
        case 'failed':
            return {
                text: trans('Couldn’t add'),
                tone: 'text-status-down',
                title: person.error ?? undefined,
            };
        default:
            return {
                text: capitalise(timeAgo(person.addedAt)),
                tone: 'text-fg-secondary',
            };
    }
}

function eventTitle(event: AccessEvent): string {
    if (event.kind === 'revoke_all') return trans('Everyone');
    const name = event.person.name ?? trans('Someone');

    return event.login ? trans(':name as :login', { name, login: event.login }) : name;
}

function eventDetail(event: AccessEvent): string {
    const by = event.by ?? 'ServerOS';
    const key = event.fingerprint ? ` · ${shortFingerprint(event.fingerprint)}` : '';
    switch (event.kind) {
        case 'give':
            return trans('Given by :name', { name: by }) + key;
        case 'request':
            return trans('Asked for access') + key;
        case 'key':
            return trans('Added their key') + key;
        case 'withdraw':
            return trans('Withdrew their request');
        case 'approve':
            return trans('Approved by :name', { name: by }) + key;
        case 'decline':
            return trans('Turned down by :name', { name: by });
        case 'retry':
            return trans('Tried again by :name', { name: by });
        case 'revoke':
            return trans('Removed by :name', { name: by });
        case 'revoke_all':
            return (
                trans('Removed by :name', { name: by }) +
                (event.count ? ` · ${event.count === 1 ? trans('1 person') : trans(':count people', { count: String(event.count) })}` : '')
            );
        case 'failed':
            return event.error ?? trans('The machine couldn’t add the key');
        case 'end':
            return event.reason === 'left' ? trans('Left the workspace') : trans('Their access expired');
        default:
            return '';
    }
}

function eventStatus(event: AccessEvent): { text: string; tone: string } {
    switch (event.kind) {
        case 'give':
            return { text: trans('Given'), tone: 'text-status-live' };
        case 'approve':
            return { text: trans('Approved'), tone: 'text-status-live' };
        case 'key':
            return { text: trans('Key added'), tone: 'text-status-live' };
        case 'request':
            return { text: trans('Asked'), tone: 'text-status-pending' };
        case 'failed':
            return { text: trans('Failed'), tone: 'text-status-down' };
        case 'decline':
            return { text: trans('Turned down'), tone: 'text-fg-muted' };
        case 'withdraw':
            return { text: trans('Withdrawn'), tone: 'text-fg-muted' };
        case 'retry':
            return { text: trans('Tried again'), tone: 'text-fg-muted' };
        case 'end':
            return { text: trans('Ended'), tone: 'text-fg-muted' };
        default:
            return { text: trans('Removed'), tone: 'text-fg-muted' };
    }
}

export default function MachineAccessTab({ access, workspaceSlug, workspaceName, machineId, machineName, className, onTab }: Props) {
    const [giving, setGiving] = useState(false);
    const [keyMode, setKeyMode] = useState<'ask' | 'key' | 'own'>('ask');
    const [addingKey, setAddingKey] = useState(false);
    const [confirmAll, setConfirmAll] = useState(false);
    const [busy, setBusy] = useState(false);

    const people = access.people;
    const withAccess = people.filter((person) => person.state === 'active').length;
    const waitingForMe = people.find((person) => person.mine && person.state === 'waiting_key');
    const askedByMe = people.some((person) => person.mine && person.state === 'requested');

    const command = sshCommand(access, access.login);
    const prompt = `${access.login}@${access.hostname}`;

    const keysOnly = (() => {
        const ssh = access.ssh;
        if (!ssh || ssh.passwords === null) return null;

        return !ssh.passwords && !ssh.keyboardInteractive;
    })();

    const lastChange = (() => {
        const change = access.lastChange;
        if (!change) return null;

        return change.by
            ? trans('Last changed :date by :name', {
                  date: dayMonth(change.at),
                  name: change.by,
              })
            : trans('Last changed :date', { date: dayMonth(change.at) });
    })();

    const activityUrl = onWorkspace(
        activityRoutes.index(workspaceSlug, {
            query: { machine: machineId },
        }),
    ).url;

    function route(name: 'approve' | 'decline' | 'retry' | 'destroy' | 'show', person: AccessPerson) {
        return onWorkspace(
            accessRoutes[name]({
                workspace: workspaceSlug,
                machine: machineId,
                access: person.id,
            }),
        );
    }

    function send(method: 'post' | 'delete', url: string, done?: () => void): void {
        if (busy) return;
        setBusy(true);
        router.visit(url, {
            method,
            preserveScroll: true,
            only: ['access'],
            onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('That didn’t work. Try again.')),
            onSuccess: () => done?.(),
            onFinish: () => setBusy(false),
        });
    }

    function openKey(mode: 'ask' | 'key' | 'own'): void {
        setKeyMode(mode);
        setAddingKey(true);
    }

    function removeEveryone(): void {
        send(
            'delete',
            onWorkspace(
                accessRoutes.destroyAll({
                    workspace: workspaceSlug,
                    machine: machineId,
                }),
            ).url,
            () => setConfirmAll(false),
        );
    }

    function canChange(person: AccessPerson): boolean {
        return access.canApprove || person.mine;
    }

    function hasMenu(person: AccessPerson): boolean {
        return !!person.fingerprint || (canChange(person) && !['adding', 'removing'].includes(person.state));
    }

    const moving = people.some((person) => ['adding', 'removing'].includes(person.state));
    useEffect(() => {
        if (!moving) return;
        const poll = setInterval(reload, 3000);

        return () => clearInterval(poll);
    }, [moving]);

    const steps = [
        {
            title: trans('They ask with their public key'),
            detail: trans('The line in ~/.ssh/id_ed25519.pub on their computer.'),
        },
        {
            title: trans('An owner or admin approves it'),
            detail: trans('Here, or from the email ServerOS sends them.'),
        },
        {
            title: trans('ServerOS adds the key to :name', {
                name: machineName,
            }),
            detail: trans('As :login, until someone removes it or it ends.', { login: access.login }),
        },
    ];

    return (
        <div className={cn('flex min-h-full flex-col xl:flex-row', className)}>
            <div className="flex min-w-0 flex-1 flex-col gap-3 px-6 py-4">
                <DashTray
                    icon="lock-fill"
                    title={trans('SSH Access')}
                    panelClass="px-[18px] pt-3 pb-3.5"
                    meta={
                        <>
                            {keysOnly !== null ? (
                                <span
                                    className={cn(
                                        'inline-flex h-5 items-center gap-[5px] rounded-[10px] pr-2 pl-[7px] align-middle text-[12px]/4 font-medium tracking-[-0.005em]',
                                        keysOnly ? 'bg-[rgba(62,196,109,0.14)] text-status-live' : 'bg-[rgba(240,148,60,0.14)] text-status-pending',
                                    )}
                                    title={
                                        keysOnly
                                            ? trans(':name only takes SSH keys', {
                                                  name: machineName,
                                              })
                                            : trans(':name also takes passwords over SSH', {
                                                  name: machineName,
                                              })
                                    }
                                >
                                    <span className="size-1.5 rounded-full bg-current" />
                                    {keysOnly ? trans('Keys only') : trans('Passwords on')}
                                </span>
                            ) : null}
                        </>
                    }
                    actions={
                        lastChange ? (
                            <span className="hidden truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted sm:block" suppressHydrationWarning>
                                {lastChange}
                            </span>
                        ) : null
                    }
                >
                    <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
                        <ol className="flex min-w-0 flex-1 flex-col gap-3.5 pt-1">
                            {steps.map((step, index) => (
                                <li key={index} className="flex items-start gap-3">
                                    <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-[#d6d6d6] text-[11px]/[14px] text-fg-muted dark:border-[#424242]">
                                        {index + 1}
                                    </span>
                                    <span className="flex min-w-0 flex-col">
                                        <span className="text-[13px]/5 tracking-[-0.005em] text-fg-primary">{step.title}</span>
                                        <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{step.detail}</span>
                                    </span>
                                </li>
                            ))}
                        </ol>
                        <div
                            className="flex w-full shrink-0 flex-col gap-0.5 rounded-[8px] border-[0.5px] border-edge-card bg-[#f3f3f3] px-3.5 py-3 font-ui-mono text-[12px]/5 shadow-field lg:w-[380px] dark:bg-[#111]"
                            aria-label={trans('How they sign in')}
                        >
                            <p className="truncate">
                                <span className="text-fg-faint">$ </span>
                                <span className="text-fg-primary">cat ~/.ssh/id_ed25519.pub</span>
                            </p>
                            <p className="truncate text-fg-muted">
                                <span className="text-fg-faint"># </span>
                                {trans('paste that line into ServerOS')}
                            </p>
                            <p className="truncate text-fg-muted">
                                <span className="text-fg-faint"># </span>
                                {trans('once it’s approved:')}
                            </p>
                            <p className="truncate">
                                <span className="text-fg-faint">$ </span>
                                <span className="text-fg-primary">{command}</span>
                            </p>
                            <p className="truncate">
                                <span className="text-status-live">{prompt}</span>
                                <span className="text-fg-muted">:~$ </span>
                                <span className="text-fg-secondary">▍</span>
                            </p>
                        </div>
                    </div>
                </DashTray>

                <DashTray
                    icon="user-fill"
                    title={trans('People')}
                    meta={
                        withAccess === 1
                            ? trans('1 with access')
                            : trans(':count with access', {
                                  count: String(withAccess),
                              })
                    }
                    panelClass="px-[18px] pt-3 pb-3.5"
                    actions={
                        access.canApprove ? (
                            <DashButton size="sm" label={trans('Add people')} onClick={() => setGiving(true)} />
                        ) : waitingForMe ? (
                            <DashButton size="sm" label={trans('Add your key')} onClick={() => openKey('key')} />
                        ) : !askedByMe ? (
                            <DashButton size="sm" label={trans('Ask for access')} onClick={() => openKey('ask')} />
                        ) : null
                    }
                >
                    <div className="overflow-x-auto">
                        <div className="flex min-w-[660px] flex-col">
                            <div className="flex items-center gap-3 border-b-[0.5px] border-edge-tabs pb-2 text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                <span className="min-w-0 flex-1">{trans('Person')}</span>
                                <span className="w-[112px] shrink-0">{trans('Type')}</span>
                                <span className="w-[128px] shrink-0">{trans('Logs in as')}</span>
                                <span className="w-[150px] shrink-0">{trans('Key')}</span>
                                <span className="w-[120px] shrink-0">{trans('Added')}</span>
                                <span className="w-7 shrink-0" />
                            </div>

                            {people.map((person) => {
                                const personStatus = status(person);

                                return (
                                    <div key={person.id} className="flex h-[52px] items-center gap-3 border-b-[0.5px] border-edge-tabs last:border-b-0">
                                        <span className="flex min-w-0 flex-1 items-center gap-2.5">
                                            {person.external ? (
                                                <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full border-[0.5px] border-dashed border-[#c4c4c4] bg-surface-badge text-[11px]/[14px] font-medium text-fg-secondary dark:border-[#424242] dark:bg-[#292929]">
                                                    {initials(person.name)}
                                                </span>
                                            ) : (
                                                <DashAvatar src={person.avatar} name={person.name} size={26} />
                                            )}
                                            <span className="flex min-w-0 flex-col">
                                                <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{person.name}</span>
                                                <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">{person.email}</span>
                                            </span>
                                        </span>
                                        <span className="flex w-[112px] shrink-0 flex-col items-start">
                                            {person.external ? (
                                                <>
                                                    <span className="flex h-5 items-center rounded-[10px] bg-[rgba(245,168,51,0.14)] px-[7px] text-[12px]/4 font-medium tracking-[-0.005em] text-[#c27c12] dark:text-[#f5a833]">
                                                        {trans('External')}
                                                    </span>
                                                    {person.expiresAt ? (
                                                        <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted" suppressHydrationWarning>
                                                            {trans('Until :date', {
                                                                date: dayMonth(person.expiresAt),
                                                            })}
                                                        </span>
                                                    ) : null}
                                                </>
                                            ) : (
                                                <span className="text-[13px]/5 tracking-[-0.005em] text-fg-secondary">{person.role ?? trans('Left')}</span>
                                            )}
                                        </span>
                                        <span className="flex h-7 w-[128px] shrink-0 items-center rounded-[6px] border-[0.5px] border-edge-card bg-surface-field pr-2 pl-[9px] font-ui-mono text-[12px]/4 text-fg-primary shadow-field">
                                            {person.login}
                                        </span>
                                        <span className="flex w-[150px] shrink-0 flex-col">
                                            {person.fingerprint ? (
                                                <>
                                                    <span className="truncate font-ui-mono text-[11.5px]/5 text-fg-secondary" title={person.fingerprint}>
                                                        {shortFingerprint(person.fingerprint)}
                                                    </span>
                                                    <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                                        {[person.keyType, person.comment].filter(Boolean).join(' · ')}
                                                    </span>
                                                </>
                                            ) : (
                                                <span className="text-[13px]/5 text-fg-faint">{trans('No key yet')}</span>
                                            )}
                                        </span>
                                        <span className="w-[120px] shrink-0">
                                            {person.mine && person.state === 'waiting_key' ? (
                                                <DashButton size="sm" label={trans('Add your key')} onClick={() => openKey('key')} />
                                            ) : (
                                                <span
                                                    className={cn('block truncate text-[13px]/5 tracking-[-0.005em]', personStatus.tone)}
                                                    title={personStatus.title}
                                                    suppressHydrationWarning
                                                >
                                                    {personStatus.text}
                                                </span>
                                            )}
                                        </span>
                                        <span className="flex w-7 shrink-0 justify-end">
                                            {hasMenu(person) ? (
                                                <DropdownMenu>
                                                    <DropdownMenuTrigger asChild>
                                                        <button
                                                            type="button"
                                                            className="flex size-7 cursor-pointer items-center justify-center rounded-[6px] text-fg-tertiary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-surface-hover"
                                                            aria-label={trans('More for :name', {
                                                                name: person.name,
                                                            })}
                                                        >
                                                            <Ellipsis size={16} strokeWidth={1.6} />
                                                        </button>
                                                    </DropdownMenuTrigger>
                                                    <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="end">
                                                        {access.canApprove && person.state === 'requested' ? (
                                                            <>
                                                                <DropdownMenuItem asChild>
                                                                    <Link href={route('show', person).url}>
                                                                        <FilledIcon name="lock-fill" />
                                                                        {trans('Review request')}
                                                                    </Link>
                                                                </DropdownMenuItem>
                                                                <DropdownMenuItem onSelect={() => send('post', route('approve', person).url)}>
                                                                    <FilledIcon name="check" />
                                                                    {trans('Approve')}
                                                                </DropdownMenuItem>
                                                                <DropdownMenuItem onSelect={() => send('post', route('decline', person).url)}>
                                                                    <FilledIcon name="history" />
                                                                    {trans('Turn down')}
                                                                </DropdownMenuItem>
                                                            </>
                                                        ) : null}
                                                        {person.mine && person.state === 'waiting_key' ? (
                                                            <DropdownMenuItem onSelect={() => openKey('key')}>
                                                                <FilledIcon name="key-fill" />
                                                                {trans('Add your key')}
                                                            </DropdownMenuItem>
                                                        ) : null}
                                                        {canChange(person) && person.state === 'failed' ? (
                                                            <DropdownMenuItem onSelect={() => send('post', route('retry', person).url)}>
                                                                <FilledIcon name="history" />
                                                                {trans('Try again')}
                                                            </DropdownMenuItem>
                                                        ) : null}
                                                        {person.fingerprint ? (
                                                            <DropdownMenuItem onSelect={() => void copy(person.fingerprint!)}>
                                                                <FilledIcon name="copy" />
                                                                {trans('Copy fingerprint')}
                                                            </DropdownMenuItem>
                                                        ) : null}
                                                        {canChange(person) && !['adding', 'removing'].includes(person.state) ? (
                                                            <>
                                                                <DropdownMenuSeparator />
                                                                <DropdownMenuItem
                                                                    className="text-(--ds-red) focus:bg-(--ds-red)/10 focus:text-(--ds-red)"
                                                                    onSelect={() => send('delete', route('destroy', person).url)}
                                                                >
                                                                    <FilledIcon name="lock-fill" />
                                                                    {person.mine && person.state === 'requested' ? trans('Withdraw request') : trans('Remove access')}
                                                                </DropdownMenuItem>
                                                            </>
                                                        ) : null}
                                                    </DropdownMenuContent>
                                                </DropdownMenu>
                                            ) : null}
                                        </span>
                                    </div>
                                );
                            })}

                            {!people.length ? (
                                <div className="flex flex-col gap-0.5 py-6 text-center">
                                    <span className="text-[13px]/5 text-fg-secondary">{trans('Nobody has SSH access through ServerOS yet.')}</span>
                                    <span className="text-[12px]/4 text-fg-muted">
                                        {access.canApprove
                                            ? trans('Add people, or approve someone who asks. Keys already on :name aren’t listed.', { name: machineName })
                                            : trans('Ask for access with your public key. Keys already on :name aren’t listed.', { name: machineName })}
                                    </span>
                                </div>
                            ) : null}
                        </div>
                    </div>
                </DashTray>

                <DashTray
                    icon="activity-fill"
                    title={trans('Recent changes')}
                    meta={trans('Last 7 days')}
                    panelClass="px-[18px] pt-3 pb-3.5"
                    actions={
                        <Link
                            href={activityUrl}
                            className="flex items-center gap-[9px] rounded-[5px] text-[13px]/5 tracking-[-0.005em] text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                        >
                            {trans('All in Activity')}
                            <FilledIcon name="chevron-right" size={14} className="text-fg-muted" />
                        </Link>
                    }
                >
                    <ul className="flex flex-col">
                        {access.history.map((event) => {
                            const eventState = eventStatus(event);

                            return (
                                <li key={event.id} className="flex items-center gap-3 border-b-[0.5px] border-edge-tabs py-[9px] last:border-b-0">
                                    {event.kind === 'revoke_all' || event.person.external ? (
                                        <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full border-[0.5px] border-dashed border-[#c4c4c4] bg-surface-badge text-[11px]/[14px] font-medium text-fg-secondary dark:border-[#424242] dark:bg-[#292929]">
                                            {event.kind === 'revoke_all' ? <FilledIcon name="key-fill" size={13} className="text-fg-muted" /> : initials(event.person.name)}
                                        </span>
                                    ) : (
                                        <DashAvatar src={event.person.avatar} name={event.person.name} size={26} />
                                    )}
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{eventTitle(event)}</span>
                                        <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted" title={eventDetail(event)}>
                                            {eventDetail(event)}
                                        </span>
                                    </span>
                                    <span className="flex shrink-0 flex-col items-end text-right whitespace-nowrap">
                                        <span className="text-[13px]/5 tracking-[-0.005em] text-fg-secondary" suppressHydrationWarning>
                                            {when(event.at)}
                                        </span>
                                        <span className={cn('text-[12px]/4 tracking-[-0.005em]', eventState.tone)}>{eventState.text}</span>
                                    </span>
                                </li>
                            );
                        })}
                        {!access.history.length ? <li className="py-4 text-center text-[13px]/5 text-fg-muted">{trans('No changes to SSH access in the last 7 days.')}</li> : null}
                    </ul>
                </DashTray>
            </div>

            <aside className="flex w-full shrink-0 flex-col gap-[22px] border-edge-tabs p-5 max-xl:border-t-[0.5px] xl:w-[316px] xl:border-l-[0.5px]">
                <section className="flex flex-col gap-2.5">
                    <h2 className="text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('SSH server')}</h2>
                    {access.ssh ? (
                        [
                            {
                                key: 'passwords',
                                label: trans('Passwords'),
                                detail: trans('Signing in with a password'),
                                value: access.ssh.passwords === null ? '—' : access.ssh.passwords || access.ssh.keyboardInteractive ? trans('On') : trans('Off'),
                                warn: !!access.ssh.passwords || access.ssh.keyboardInteractive,
                            },
                            {
                                key: 'root',
                                label: trans('Root'),
                                detail: trans('Signing in as root'),
                                value: rootLabel(access.ssh.rootLogin),
                                warn: access.ssh.rootLogin === 'yes',
                            },
                            {
                                key: 'port',
                                label: trans('Port'),
                                detail: trans('Where sshd listens'),
                                value: access.ssh.ports.join(', ') || '—',
                                warn: false,
                            },
                        ].map((row) => (
                            <div key={row.key} className="flex items-center gap-2.5">
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="text-[13px]/5 tracking-[-0.005em] text-fg-secondary">{row.label}</span>
                                    <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{row.detail}</span>
                                </span>
                                <span className={cn('text-[13px]/5 tracking-[-0.005em]', row.warn ? 'text-status-pending' : 'text-fg-primary')}>{row.value}</span>
                            </div>
                        ))
                    ) : (
                        <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                            {trans(':name hasn’t sent its SSH settings. They come with the security watch in its policy.', { name: machineName })}
                        </p>
                    )}
                </section>

                <section className="flex flex-col gap-2.5">
                    <h2 className="text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Failed sign-ins')}</h2>
                    {access.signIns ? (
                        <>
                            <div className="grid grid-cols-2 overflow-hidden rounded-[7px] border-[0.5px] border-edge-card bg-surface-field shadow-field">
                                {[
                                    {
                                        label: trans('Failed'),
                                        value: access.signIns.failed,
                                    },
                                    {
                                        label: trans('Addresses'),
                                        value: access.signIns.sources,
                                    },
                                    {
                                        label: trans('Tried root'),
                                        value: access.signIns.root,
                                    },
                                    {
                                        label: trans('With a password'),
                                        value: access.signIns.password,
                                    },
                                ].map((cell, index) => (
                                    <span
                                        key={index}
                                        className={cn('flex flex-col px-2.5 py-2', index % 2 === 1 ? 'border-l-[0.5px] border-edge-card' : '', index > 1 ? 'border-t-[0.5px] border-edge-card' : '')}
                                    >
                                        <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{cell.label}</span>
                                        <span className="text-[15px]/5 font-medium tracking-[-0.01em] text-fg-primary tabular-nums" suppressHydrationWarning>
                                            {cell.value.toLocaleString()}
                                        </span>
                                    </span>
                                ))}
                            </div>
                            <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                {access.signIns.hours === 1
                                    ? trans('In the last hour, counted on :name. The addresses never leave it.', { name: machineName })
                                    : trans('In the last :hours hours, counted on :name. The addresses never leave it.', {
                                          hours: String(access.signIns.hours),
                                          name: machineName,
                                      })}
                            </p>
                        </>
                    ) : (
                        <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                            {trans(':name hasn’t sent sign-in counts. They come with the security watch when its logs can be read.', { name: machineName })}
                        </p>
                    )}
                </section>

                <section className="flex flex-col gap-2.5">
                    <div className="flex items-center gap-2">
                        <h2 className="min-w-0 flex-1 text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Keys added by hand')}</h2>
                        <button
                            type="button"
                            className="cursor-pointer rounded-[4px] text-[13px]/5 tracking-[-0.005em] text-fg-secondary underline underline-offset-2 hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                            onClick={() => onTab?.('terminal')}
                        >
                            {trans('Terminal')}
                        </button>
                    </div>
                    <div className="flex items-center gap-2.5">
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-[7px] border-[0.5px] border-[#d9d9d9] bg-surface-badge dark:border-[#383838]">
                            <FilledIcon name="key-fill" size={14} className="text-fg-muted" />
                        </span>
                        <span className="flex min-w-0 flex-col">
                            <span className="text-[13px]/5 tracking-[-0.005em] text-fg-primary">{trans('Not listed here')}</span>
                            <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{trans('ServerOS can’t see them')}</span>
                        </span>
                    </div>
                    <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                        {trans('People shows only keys ServerOS added. Keys that were already in authorized_keys on :name, or added there by hand, still work.', { name: machineName })}
                    </p>
                </section>

                {access.canApprove && people.length ? (
                    <section className="flex flex-col items-start gap-1">
                        <button
                            type="button"
                            className="cursor-pointer rounded-[4px] text-[13px]/5 tracking-[-0.005em] text-status-down hover:underline focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                            onClick={() => setConfirmAll(true)}
                        >
                            {trans('Remove everyone')}
                        </button>
                        <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                            {trans('Takes every key ServerOS added off :name.', {
                                name: machineName,
                            })}
                        </p>
                    </section>
                ) : null}
            </aside>

            {access.canApprove ? (
                <GiveAccessDialog
                    open={giving}
                    onOpenChange={setGiving}
                    workspaceSlug={workspaceSlug}
                    workspaceName={workspaceName}
                    machineId={machineId}
                    machineName={machineName}
                    login={access.login}
                    members={access.members}
                    expiryDays={access.expiryDays}
                />
            ) : null}
            <AddKeyDialog
                open={addingKey}
                onOpenChange={setAddingKey}
                workspaceSlug={workspaceSlug}
                machineId={machineId}
                machineName={machineName}
                login={access.login}
                mode={keyMode}
            />
            <Dialog open={confirmAll} onOpenChange={setConfirmAll}>
                <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-md" showCloseButton={false}>
                    <div className="flex flex-col gap-1 px-5 pt-[18px] pb-4">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">
                            {trans('Remove everyone from :name?', {
                                name: machineName,
                            })}
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans('ServerOS takes off every key it added and drops requests that are waiting. Keys added by hand stay.')}
                        </DialogDescription>
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                        <DashButton label={trans('Cancel')} onClick={() => setConfirmAll(false)} />
                        <DashButton variant="danger" label={trans('Remove everyone')} loading={busy} onClick={removeEveryone} />
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
