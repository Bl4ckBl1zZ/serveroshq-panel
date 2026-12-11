/** resources/js/components/apps/AppSchedules.vue */
import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { AppDeploy, Schedule } from '@/ui/components/apps/appTypes';
import { fieldErrors, rowStatus, sendJson } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import DashUnitField from '@/ui/components/dash/DashUnitField';
import ConsolePasskeyUnlock from '@/ui/components/machines/ConsolePasskeyUnlock';
import FilterPills from '@/ui/components/dash/FilterPills';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { edit as securityEdit } from '@/ui/routes/security';
import appsRoutes from '@/ui/routes/workspace/apps';
import consoleRoutes from '@/ui/routes/workspace/console';

type Props = {
    deploy: AppDeploy;
    workspaceSlug: string;
    machineId: number;
    canManage: boolean;
    online: boolean;
    running: boolean;
    consoleLock: {
        twoFactorEnabled: boolean;
        authenticator: boolean;
        passkey: boolean;
        unlockedUntil: string | null;
        minutes: number;
    };
    onLog?: (jobId: string, title: string) => void;
    onSaved?: (schedules: Schedule[]) => void;
    onUnlocked?: () => void;
};

type Draft = {
    id?: string;
    name: string | null;
    command: string;
    cron: string;
    enabled: boolean;
    timeout: number;
};

function draftOf(schedule: Schedule): Draft {
    return {
        id: schedule.id,
        name: schedule.name,
        command: schedule.command,
        cron: schedule.cron,
        enabled: schedule.enabled,
        timeout: schedule.timeout,
    };
}

function describeCron(cron: string): string | null {
    const value = cron.trim();
    const fixed: Record<string, string> = {
        '* * * * *': trans('Every minute'),
        '@hourly': trans('Every hour'),
        '0 * * * *': trans('Every hour'),
        '@daily': trans('Every day at 00:00 UTC'),
        '@midnight': trans('Every day at 00:00 UTC'),
        '@weekly': trans('Every Sunday at 00:00 UTC'),
        '@monthly': trans('On the 1st at 00:00 UTC'),
        '@yearly': trans('On 1 January at 00:00 UTC'),
        '@annually': trans('On 1 January at 00:00 UTC'),
    };
    if (fixed[value]) return fixed[value];
    let match = /^\*\/(\d+) \* \* \* \*$/.exec(value);
    if (match) {
        return trans('Every :count minutes', { count: match[1] });
    }
    match = /^(\d+) (\d+) \* \* \*$/.exec(value);
    if (match) {
        return trans('Every day at :time UTC', {
            time: `${match[2].padStart(2, '0')}:${match[1].padStart(2, '0')}`,
        });
    }

    return null;
}

function lastRun(schedule: Schedule): {
    status: ReturnType<typeof rowStatus>['status'];
    label: string;
} | null {
    const run = schedule.lastRun;
    if (!run) return null;
    if (run.state === 'succeeded' && run.exitCode !== null && run.exitCode !== 0) {
        return {
            status: 'down',
            label: trans('Exit :code', { code: String(run.exitCode) }),
        };
    }

    return rowStatus({ state: run.state });
}

const blank = (): Draft => ({
    name: null,
    command: '',
    cron: '* * * * *',
    enabled: true,
    timeout: 300,
});

export default function AppSchedules({ deploy, workspaceSlug, machineId, canManage, running, consoleLock, onLog, onSaved, onUnlocked }: Props) {
    const [list, setListState] = useState<Schedule[]>(deploy.schedules);
    const listNow = useRef(list);
    const setList = (next: Schedule[]) => {
        listNow.current = next;
        setListState(next);
    };
    const [saving, setSavingState] = useState(false);
    const savingNow = useRef(false);
    const setSaving = (value: boolean) => {
        savingNow.current = value;
        setSavingState(value);
    };
    const [needs, setNeedsState] = useState<'two_factor' | 'unlock' | null>(null);
    const needsNow = useRef<'two_factor' | 'unlock' | null>(null);
    const setNeeds = (value: 'two_factor' | 'unlock' | null) => {
        needsNow.current = value;
        setNeedsState(value);
    };
    const [unlockCode, setUnlockCode] = useState('');
    const [unlockError, setUnlockError] = useState<string | null>(null);
    const [unlocking, setUnlocking] = useState(false);
    const retry = useRef<Draft[] | null>(null);

    useWatch(deploy.schedules, (next) => {
        if (!savingNow.current) setList(next);
    });

    /** Saves the whole list. Gives the field errors, if any. */
    async function put(next: Draft[]): Promise<Record<string, string> | null> {
        setSaving(true);
        try {
            const answer = await sendJson(
                onWorkspace(
                    appsRoutes.schedules({
                        workspace: workspaceSlug,
                        machine: machineId,
                        service: deploy.service,
                    }),
                ).url,
                'PUT',
                { schedules: next },
            );
            if (answer.ok) {
                const saved = (answer.body.schedules ?? []) as Schedule[];
                setList(saved);
                setNeeds(null);
                retry.current = null;
                onSaved?.(saved);

                return null;
            }
            if (answer.body.code === 'two_factor_required') {
                setNeeds('two_factor');
                retry.current = next;

                return {};
            }
            if (answer.body.code === 'console_locked') {
                setNeeds('unlock');
                retry.current = next;

                return {};
            }
            setNeeds(null);
            retry.current = null;
            if (answer.status === 422) return fieldErrors(answer.body);
            toast.error(describe(answer.status, answer.body));

            return {};
        } catch (cause) {
            toast.error(errorMessage(cause));

            return {};
        } finally {
            setSaving(false);
        }
    }

    async function unlock(code: string = unlockCode): Promise<void> {
        if (code.length !== 6 || unlocking) return;
        setUnlocking(true);
        setUnlockError(null);
        try {
            const answer = await sendJson(onWorkspace(consoleRoutes.unlock(workspaceSlug)).url, 'POST', { code });
            setUnlockCode('');
            if (!answer.ok) {
                setUnlockError(describe(answer.status, answer.body));

                return;
            }
            await saveAfterUnlock();
        } catch (cause) {
            setUnlockError(errorMessage(cause));
        } finally {
            setUnlocking(false);
        }
    }

    async function saveAfterUnlock(): Promise<void> {
        onUnlocked?.();
        if (!retry.current) return;
        const pendingList = retry.current;
        const errors = await put(pendingList);
        if (errors === null) {
            setEditOpen(false);
            toast.success(trans('Scheduled commands saved.'));
        } else if (!needsNow.current) {
            const index = editing.id ? pendingList.findIndex((d) => d.id === editing.id) : pendingList.length - 1;
            showEditErrors(errors, index);
        }
    }

    /* Add or edit one */
    const [editOpen, setEditOpenState] = useState(false);
    const [editing, setEditing] = useState<Draft>(blank);
    const [editErrors, setEditErrors] = useState<Record<string, string>>({});

    function setEditOpen(open: boolean): void {
        setEditOpenState(open);
        if (!open && needsNow.current === 'unlock') {
            setNeeds(null);
            retry.current = null;
        }
    }

    function edit(change: Partial<Draft>): void {
        setEditing((current) => ({ ...current, ...change }));
    }

    function openAdd(): void {
        setEditing(blank());
        setEditErrors({});
        setNeeds(null);
        setEditOpenState(true);
    }

    function openEdit(schedule: Schedule): void {
        setEditing(draftOf(schedule));
        setEditErrors({});
        setNeeds(null);
        setEditOpenState(true);
    }

    function showEditErrors(errors: Record<string, string>, index: number): void {
        const prefix = `schedules.${index}.`;
        setEditErrors(Object.fromEntries(Object.entries(errors).map(([key, message]) => [key.startsWith(prefix) ? key.slice(prefix.length) : 'form', message])));
    }

    async function saveEdit(): Promise<void> {
        const next = list.map(draftOf);
        const draft = {
            ...editing,
            name: editing.name?.trim() || null,
            command: editing.command.trim(),
            cron: editing.cron.trim(),
            timeout: Number(editing.timeout) || 300,
        };
        const found = draft.id ? next.findIndex((d) => d.id === draft.id) : -1;
        const editIndex = found === -1 ? next.length : found;
        next[editIndex] = draft;
        setEditErrors({});
        const errors = await put(next);
        if (errors === null) {
            setEditOpen(false);
            toast.success(trans('Scheduled commands saved.'));

            return;
        }
        showEditErrors(errors, editIndex);
    }

    async function toggle(schedule: Schedule, on: boolean): Promise<void> {
        const next = listNow.current.map((s) => (s.id === schedule.id ? { ...draftOf(s), enabled: on } : draftOf(s)));
        const errors = await put(next);
        if (errors !== null && needsNow.current) {
            setEditing({ ...draftOf(schedule), enabled: on });
            setEditErrors({});
            setEditOpenState(true);
        } else if (errors !== null) {
            toast.error(Object.values(errors)[0] ?? trans('Couldn’t save it.'));
        }
    }

    const [removing, setRemoving] = useState<Schedule | null>(null);

    async function remove(): Promise<void> {
        const target = removing;
        if (!target) return;
        const errors = await put(listNow.current.filter((s) => s.id !== target.id).map(draftOf));
        if (errors === null) {
            setRemoving(null);
        } else if (needsNow.current) {
            setRemoving(null);
            setEditing(draftOf(target));
            setEditErrors({});
            setEditOpenState(true);
        }
    }

    const presets = [
        { value: '* * * * *', label: trans('Every minute') },
        { value: '*/5 * * * *', label: trans('5 minutes') },
        { value: '@hourly', label: trans('Hourly') },
        { value: '@daily', label: trans('Daily') },
        { value: '@weekly', label: trans('Weekly') },
    ];

    const preset = presets.find((p) => p.value === editing.cron.trim())?.value ?? '';

    const unavailable = deploy.schedulesUnavailable;

    return (
        <>
            <section className="dash-card flex flex-col overflow-hidden">
                <div className="flex flex-wrap items-center gap-3 px-[18px] py-3">
                    <div className="flex min-w-0 flex-1 flex-col">
                        <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Scheduled commands')}</h2>
                        <p className="text-[13px]/5 text-fg-tertiary">
                            {unavailable ?? trans('Each runs in :app’s live container when it’s due, as the person who saved it, never on top of its own last run. Times are UTC.', { app: deploy.service })}
                        </p>
                    </div>
                    {canManage && !unavailable ? <DashButton size="sm" label={trans('Add command')} disabled={saving || list.length >= 20} onClick={openAdd} /> : null}
                </div>

                {!unavailable && canManage && !consoleLock.twoFactorEnabled ? (
                    <p className="border-t-[0.5px] border-edge-row px-[18px] py-2.5 text-[12.5px]/[18px] text-fg-secondary">
                        {trans('They run commands on the machine as you, so saving them needs two-factor authentication on your account and the console unlocked, as the console does.')}{' '}
                        <a href={securityEdit().url} className="text-fg-primary underline decoration-from-font underline-offset-2">
                            {trans('Set up two-factor')}
                        </a>
                    </p>
                ) : !unavailable && !running && list.length ? (
                    <p className="border-t-[0.5px] border-edge-row px-[18px] py-2.5 text-[12.5px]/[18px] text-fg-secondary">
                        {trans(':app isn’t running, so these wait until a deploy works.', {
                            app: deploy.service,
                        })}
                    </p>
                ) : null}

                {!unavailable ? (
                    <DashTable
                        className="border-t-[0.5px] border-edge-row"
                        head={
                            <>
                                <DashTh icon="terminal-fill" fill first>
                                    {trans('Command')}
                                </DashTh>
                                <DashTh icon="history" width={200}>
                                    {trans('Schedule')}
                                </DashTh>
                                <DashTh icon="activity-fill" width={200}>
                                    {trans('Last run')}
                                </DashTh>
                                <DashTh icon="update-fill" width={130}>
                                    {trans('Next run')}
                                </DashTh>
                                <DashTh width={canManage ? 150 : 80} className="border-r-0!">
                                    {trans('On')}
                                </DashTh>
                            </>
                        }
                    >
                        {list.map((schedule) => {
                            const last = lastRun(schedule);
                            const cron = describeCron(schedule.cron);

                            return (
                                <DashTr key={schedule.id}>
                                    <DashTd first height={52}>
                                        <span className="flex min-w-0 flex-col">
                                            {schedule.name ? <span className="truncate text-fg-primary">{schedule.name}</span> : null}
                                            <span className={cn('max-w-[420px] truncate font-ui-mono text-[12px]/4', schedule.name ? 'text-fg-muted' : 'text-fg-primary')} title={schedule.command}>
                                                {schedule.command}
                                            </span>
                                        </span>
                                    </DashTd>
                                    <DashTd height={52}>
                                        <span className="flex min-w-0 flex-col">
                                            <span className="font-ui-mono text-[12px]/4 text-fg-primary">{schedule.cron}</span>
                                            {cron ? <span className="text-[12px]/4 text-fg-muted">{cron}</span> : null}
                                        </span>
                                    </DashTd>
                                    <DashTd height={52}>
                                        {schedule.lastRun && last ? (
                                            <button
                                                type="button"
                                                className="flex cursor-pointer items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                title={trans('Open its output')}
                                                onClick={() => onLog?.(schedule.lastRun!.jobId, schedule.name ?? schedule.command)}
                                            >
                                                <StatusBadge status={last.status} label={last.label} />
                                                <span className="text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                                    {timeAgo(schedule.lastRun.at)}
                                                </span>
                                            </button>
                                        ) : (
                                            <span className="text-fg-muted">{trans('Not yet')}</span>
                                        )}
                                    </DashTd>
                                    <DashTd height={52}>
                                        <span className="text-fg-secondary" title={schedule.nextRunAt ? new Date(schedule.nextRunAt).toLocaleString() : undefined} suppressHydrationWarning>
                                            {schedule.enabled && schedule.nextRunAt ? timeAgo(schedule.nextRunAt) : '–'}
                                        </span>
                                    </DashTd>
                                    <DashTd height={52} className="border-r-0!">
                                        <DashSwitch value={schedule.enabled} size="sm" label={trans('Run it on schedule')} disabled={!canManage || saving} onValueChange={(on) => void toggle(schedule, on)} />
                                        {canManage ? (
                                            <>
                                                <span className="grow" />
                                                <DashButton size="sm" label={trans('Edit')} disabled={saving} onClick={() => openEdit(schedule)} />
                                                <button
                                                    type="button"
                                                    className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-50"
                                                    aria-label={trans('Remove')}
                                                    disabled={saving}
                                                    onClick={() => setRemoving(schedule)}
                                                >
                                                    <X className="size-3.5" strokeWidth={1.75} />
                                                </button>
                                            </>
                                        ) : null}
                                    </DashTd>
                                </DashTr>
                            );
                        })}
                        {list.length === 0 ? (
                            <tr>
                                <td colSpan={5} className="px-5 py-4 text-[13px]/5 text-fg-muted">
                                    {trans('None yet. Add one to run something like php artisan schedule:run every minute.')}
                                </td>
                            </tr>
                        ) : null}
                    </DashTable>
                ) : null}
            </section>

            <Dialog open={editOpen} onOpenChange={setEditOpen}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>
                            {needs === 'unlock' ? trans('Unlock the console') : needs === 'two_factor' ? trans('Two-factor authentication needed') : editing.id ? trans('Edit scheduled command') : trans('Schedule a command')}
                        </DialogTitle>
                        <DialogDescription className={cn(needs && 'sr-only')}>{trans('It runs with sh -c in :app’s live container, as you.', { app: deploy.service })}</DialogDescription>
                    </DialogHeader>

                    {needs === 'unlock' ? (
                        <form
                            className="flex flex-col items-center gap-4 py-2 text-center"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void unlock();
                            }}
                        >
                            <p className="text-[13px]/5 text-fg-secondary">
                                {consoleLock.authenticator
                                    ? trans('Unlock the console to save this. Enter the 6-digit code from your authenticator app. It stays unlocked for :minutes minutes on this device.', { minutes: String(consoleLock.minutes) })
                                    : trans('Unlock the console to save this. Confirm it’s you with your passkey. It stays unlocked for :minutes minutes on this device.', { minutes: String(consoleLock.minutes) })}
                            </p>
                            {consoleLock.authenticator ? (
                                <>
                                    <InputOTP value={unlockCode} onChange={setUnlockCode} maxLength={6} disabled={unlocking} autoFocus onComplete={(code: string) => void unlock(code)}>
                                        <InputOTPGroup>
                                            {[0, 1, 2, 3, 4, 5].map((index) => (
                                                <InputOTPSlot key={index} index={index} />
                                            ))}
                                        </InputOTPGroup>
                                    </InputOTP>
                                    {unlockError ? (
                                        <p className="text-[12px]/4 text-status-down" role="alert">
                                            {unlockError}
                                        </p>
                                    ) : null}
                                </>
                            ) : null}
                            {consoleLock.passkey ? <ConsolePasskeyUnlock primary={!consoleLock.authenticator} onUnlocked={() => void saveAfterUnlock()} /> : null}
                            <div className="flex justify-end gap-2 self-stretch">
                                <DashButton size="sm" label={trans('Back')} onClick={() => setNeeds(null)} />
                                {consoleLock.authenticator ? (
                                    <DashButton size="sm" type="submit" variant="primary" label={trans('Unlock and save')} loading={unlocking || saving} disabled={unlockCode.length !== 6} />
                                ) : null}
                            </div>
                        </form>
                    ) : needs === 'two_factor' ? (
                        <div className="flex flex-col gap-4">
                            <p className="text-[13px]/5 text-fg-secondary">
                                {trans('Scheduled commands run on the machine as you, so they need two-factor authentication on your account, like the console. Turn it on, then save this again.')}
                            </p>
                            <div className="flex justify-end gap-2">
                                <DashButton size="sm" label={trans('Back')} onClick={() => setNeeds(null)} />
                                <DashButton size="sm" variant="primary" label={trans('Set up two-factor')} href={securityEdit().url} />
                            </div>
                        </div>
                    ) : (
                        <form
                            className="flex flex-col gap-4"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void saveEdit();
                            }}
                        >
                            <div className="grid gap-2">
                                <label htmlFor="schedule-command" className="text-[13px]/5">
                                    {trans('Command')}
                                </label>
                                <div className="dash-field h-auto! items-start py-2">
                                    <textarea
                                        id="schedule-command"
                                        value={editing.command}
                                        onChange={(event) => edit({ command: event.target.value })}
                                        rows={2}
                                        className="resize-y font-ui-mono text-[12.5px]/5"
                                        placeholder="php artisan schedule:run"
                                        spellCheck={false}
                                        autoComplete="off"
                                        maxLength={2000}
                                        autoFocus
                                    />
                                </div>
                                {editErrors.command ? <p className="text-[12px]/4 text-status-down">{editErrors.command}</p> : null}
                            </div>
                            <div className="grid gap-2">
                                <label htmlFor="schedule-cron" className="text-[13px]/5">
                                    {trans('When')}
                                </label>
                                <FilterPills
                                    value={preset}
                                    onValueChange={(value) => {
                                        if (value) edit({ cron: value });
                                    }}
                                    options={presets}
                                    label={trans('Common schedules')}
                                    className="self-start max-sm:max-w-full max-sm:overflow-x-auto"
                                />
                                <div className="dash-field">
                                    <input
                                        id="schedule-cron"
                                        value={editing.cron}
                                        onChange={(event) => edit({ cron: event.target.value })}
                                        className="font-ui-mono"
                                        placeholder="*/5 * * * *"
                                        spellCheck={false}
                                        autoComplete="off"
                                        maxLength={120}
                                    />
                                    {describeCron(editing.cron) ? <span className="shrink-0 text-[12px] text-fg-muted">{describeCron(editing.cron)}</span> : null}
                                </div>
                                {editErrors.cron ? (
                                    <p className="text-[12px]/4 text-status-down">{editErrors.cron}</p>
                                ) : (
                                    <p className="text-[12px]/4 text-fg-muted">{trans('Five cron fields in UTC, or @hourly, @daily, @weekly, @monthly.')}</p>
                                )}
                            </div>
                            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
                                <div className="grid gap-2">
                                    <label htmlFor="schedule-name" className="text-[13px]/5">
                                        {trans('Name (optional)')}
                                    </label>
                                    <div className="dash-field min-w-0">
                                        <input id="schedule-name" value={editing.name ?? ''} placeholder={trans('Laravel scheduler')} maxLength={80} autoComplete="off" onChange={(event) => edit({ name: event.target.value })} />
                                    </div>
                                </div>
                                <div className="grid gap-2">
                                    <label htmlFor="schedule-timeout" className="text-[13px]/5">
                                        {trans('Stop after')}
                                    </label>
                                    <DashUnitField
                                        id="schedule-timeout"
                                        value={editing.timeout}
                                        onValueChange={(value) => edit({ timeout: value as number })}
                                        number
                                        unit={trans('seconds')}
                                        inputClass="font-ui-mono"
                                        inputMode="numeric"
                                        autoComplete="off"
                                    />
                                </div>
                            </div>
                            {editErrors.timeout || editErrors.name || editErrors.form ? <p className="text-[12px]/4 text-status-down">{editErrors.timeout ?? editErrors.name ?? editErrors.form}</p> : null}
                            <div className="flex justify-end gap-2">
                                <DashButton size="sm" label={trans('Cancel')} onClick={() => setEditOpen(false)} />
                                <DashButton size="sm" type="submit" variant="primary" label={trans('Save')} loading={saving} disabled={!editing.command.trim() || !editing.cron.trim()} />
                            </div>
                        </form>
                    )}
                </DialogContent>
            </Dialog>

            <Dialog
                open={removing !== null}
                onOpenChange={(open) => {
                    if (!open) setRemoving(null);
                }}
            >
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Remove this scheduled command?')}</DialogTitle>
                        <DialogDescription>
                            <span className="font-ui-mono">{removing?.command}</span> {trans('stops running. Its past runs stay in the history.')}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex justify-end gap-2">
                        <DashButton size="sm" label={trans('Cancel')} onClick={() => setRemoving(null)} />
                        <DashButton size="sm" variant="danger" label={trans('Remove')} loading={saving} onClick={() => void remove()} />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
