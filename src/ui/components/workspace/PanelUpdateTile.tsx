/** resources/js/components/workspace/PanelUpdateTile.vue */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import InputError from '@/ui/components/InputError';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import AppButton from '@/ui/components/workspace/AppButton';
import ShellCommand from '@/ui/components/workspace/ShellCommand';
import Tile from '@/ui/components/workspace/Tile';
import { suspectRestart, watchForRestart } from '@/ui/composables/usePanelRestart';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { localInput, tomorrowEarly } from '@/ui/lib/localInput';
import { isAwayStatus } from '@/ui/lib/panelHealth';
import { SolarCopy as Copy, SolarDownload as Download } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import panelUpdateRoutes from '@/ui/routes/workspace/panel-update';

export type PanelUpdateState = {
    current: string;
    docker: boolean;
    latest: {
        version: string;
        url: string | null;
        publishedAt: string | null;
    } | null;
    available: boolean;
    upgrades: string[];
    rollback: string | null;
    checkedAt: string | null;
    reached: boolean;
    updater: boolean;
    update: {
        id: number;
        version: string;
        from: string;
        status: 'requested' | 'running' | 'done' | 'failed' | 'cancelled';
        runAt: string | null;
        error: string | null;
        by: string | null;
        requestedAt: string;
        finishedAt: string | null;
    } | null;
};

// The updater runs from the server's cron. An install upgraded from before
// 1.4.0 gets it after its nightly backup, or straight away with this.
const UPDATE_COMMAND = 'serveros-panel upgrade latest && serveros-panel schedule';

function scheduledTime(date: Date): string {
    return trans('Scheduled for :time.', { time: date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) });
}

export default function PanelUpdateTile({ state: initial }: { state: PanelUpdateState }) {
    const page = usePage<{ workspace: { slug: string } }>();

    const [state, setState] = useState<PanelUpdateState>(initial);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [selected, setSelected] = useState<string | null>(null);
    const [later, setLater] = useState<number | null>(null);
    const [runAt, setRunAt] = useState('');
    const lastPoll = useRef(0);

    useWatch(initial, (next) => setState(next));

    const pending = state.update?.status === 'requested' || state.update?.status === 'running';

    const scheduled = state.update?.status === 'requested' && state.update.runAt ? state.update : null;
    const versions = state.upgrades.map((value) => ({ value, label: value }));
    if (state.rollback) versions.push({ value: state.rollback, label: `${trans('Roll back')} · ${state.rollback}` });
    const target = versions.find(({ value }) => value === selected)?.value ?? state.upgrades[0];
    const rollingBack = !!target && target === state.rollback;
    const canUpdate = versions.length > 0 && state.docker && state.updater && !pending;

    const needsUpdater = state.available && state.docker && !state.updater && !pending;

    async function copyCommand(): Promise<void> {
        try {
            await navigator.clipboard.writeText(UPDATE_COMMAND);
            toast.success(trans('Command copied'));
        } catch {
            toast.error(trans('Could not copy. Select the command and copy it manually.'));
        }
    }

    const headline = (() => {
        const { current, latest, update } = state;
        if (scheduled) return trans('ServerOS :version', { version: scheduled.version });
        if (pending && update) {
            return trans('Updating to :version', { version: update.version });
        }
        if (state.available && latest) {
            return trans('ServerOS :version is out', { version: latest.version });
        }

        return current === 'dev' ? trans('A development build') : trans('ServerOS :version', { version: current });
    })();

    const details = (() => {
        const { current, latest, update, checkedAt, reached, docker, updater } = state;
        if (scheduled?.runAt) return [scheduledTime(new Date(scheduled.runAt))];
        if (pending) {
            return [
                update?.status === 'running'
                    ? trans('Backing up, then restarting on the new version. This page may stop answering for a minute or two, then picks up again by itself.')
                    : trans('The server starts it within a minute. It backs up first, then the panel restarts.'),
            ];
        }

        const lines: string[] = [];
        if (current === 'dev') {
            lines.push(trans('This build isn’t updated from here.'));
        } else if (state.available) {
            lines.push(trans('This install runs :version.', { version: current }));
        } else if (latest) {
            lines.push(trans('Up to date.'));
        }

        if (checkedAt) {
            lines.push(
                reached
                    ? trans('Checked :time.', { time: timeAgo(checkedAt) })
                    : trans('Couldn’t reach GitHub to check :time, so this may be out of date.', { time: timeAgo(checkedAt) }),
            );
        } else if (current !== 'dev') {
            lines.push(trans('Not checked yet.'));
        }

        if (state.available && !docker) {
            lines.push(trans('Update it the way it was installed, as in Upgrading in the self-hosting guide.'));
        } else if (state.available && !updater) {
            lines.push(
                trans(
                    'To update now, run this on the server as root. It also turns on the Update button here, which otherwise turns on by itself after the nightly backup.',
                ),
            );
        } else if (state.available) {
            lines.push(
                trans('Updating backs up first, then the panel restarts, so it’s unavailable for a minute or two. Your machines get the newest daemon once it’s back.'),
            );
        }

        if (update?.status === 'done' && update.finishedAt) {
            lines.push(trans('Updated from :from :time.', { from: update.from, time: timeAgo(update.finishedAt) }));
        } else if (update?.status === 'failed') {
            lines.push(
                trans('The update to :version failed :time: :error', {
                    version: update.version,
                    time: timeAgo(update.finishedAt ?? update.requestedAt),
                    error: update.error ?? '',
                }),
            );
        }

        return lines;
    })();

    async function poll(): Promise<void> {
        const response = await fetch(onWorkspace(panelUpdateRoutes.show(page.props.workspace.slug)).url, {
            headers: { Accept: 'application/json' },
            credentials: 'same-origin',
        }).catch(() => null);
        // The panel restarting is what this poll is waiting for: no answer, or a proxy's, says it may have gone.
        if (!response || isAwayStatus(response.status)) suspectRestart();
        if (response?.ok && response.headers.get('content-type')?.includes('application/json')) {
            const next = (await response.json()) as PanelUpdateState;
            // A rollback can bring back a panel from before the version picker.
            if (!next.upgrades) return window.location.reload();
            setState((previous) => previous === state ? next : previous);
        }
    }

    function post(url: string, data: Record<string, string | boolean> = {}, restarts = false): void {
        router.post(
            url,
            data,
            {
                preserveScroll: true,
                only: ['panelUpdate'],
                onStart: () => {
                    setBusy(true);
                    setError(null);
                },
                onError: (errors) => setError(errors.update ?? errors.run_at ?? errors.version ?? errors.confirm_rollback ?? null),
                onSuccess: () => {
                    // An update that starts now takes the panel down for a minute or two.
                    if (restarts) watchForRestart();
                    setSelected(null);
                    setLater(null);
                    setRunAt('');
                },
                onFinish: () => setBusy(false),
            },
        );
    }

    function update(): void {
        if (!target) return;
        const date = later ? new Date(runAt) : null;
        if (date && (!Number.isFinite(date.getTime()) || localInput(date) !== runAt)) {
            setError(trans('Choose a valid local time.'));
            return;
        }
        const message = rollingBack
            ? trans('Roll back to :version? Database migrations stay in place and the panel may stop working. Restoring a backup manually overwrites the database and storage.', { version: target })
            : trans('Update ServerOS to :version? It backs up first, and the panel is unavailable for a minute or two while it restarts.', { version: target });
        if (window.confirm(date ? message + ' ' + scheduledTime(date) : message)) {
            post(
                onWorkspace(panelUpdateRoutes.store(page.props.workspace.slug)).url,
                {
                    version: target,
                    confirm_rollback: rollingBack,
                    ...(date && { run_at: date.toISOString() }),
                },
                date === null,
            );
        }
    }

    function checkNow(): void {
        post(onWorkspace(panelUpdateRoutes.check(page.props.workspace.slug)).url);
    }

    const tick = useEffectEvent(() => {
        if (!pending || busy || document.hidden) return;
        const now = Date.now();
        if (scheduled?.runAt && Date.parse(scheduled.runAt) > now && now - lastPoll.current < 60_000) return;
        lastPoll.current = now;
        void poll();
    });

    useEffect(() => {
        const timer = setInterval(() => tick(), 5_000);
        return () => clearInterval(timer);
    }, []);

    return (
        <Tile id="updates" title={trans('Updates')} description={trans('This install of ServerOS, and the daemon on your machines.')} icon={Download}>
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex max-w-xl flex-col gap-1">
                    <h3 className="text-[13px]/5 font-medium">{headline}</h3>
                    <p className="text-[13px]/5 text-(--ds-text-muted)" suppressHydrationWarning>
                        {details.join(' ')}
                    </p>
                </div>
                {scheduled ? (
                    <AppButton size="sm" disabled={busy} onClick={() => post(onWorkspace(panelUpdateRoutes.cancel([page.props.workspace.slug, scheduled.id])).url)}>
                        {trans('Cancel')}
                    </AppButton>
                ) : !pending ? (
                    <div className="flex flex-wrap items-center gap-1">
                        {state.available && state.latest?.url && (!canUpdate || target === state.latest.version) ? (
                            <a href={state.latest.url} target="_blank" rel="noopener" className={appButtonClasses('quiet', 'sm')}>
                                {trans('What’s new')}
                            </a>
                        ) : null}
                        {canUpdate && (versions.length > 1 || state.rollback) ? (
                            <SelectMenu<string> value={target} options={versions} aria-label={trans('Version')} placeholder={trans('Version')}
                                disabled={busy} className={appButtonClasses('secondary', 'sm')} onValueChange={setSelected} />
                        ) : null}
                        {canUpdate && target ? (
                            <>
                                <div className="ds-segments" role="group" aria-label={trans('When')}>
                                    <button type="button" className="cursor-pointer" disabled={busy} aria-pressed={!later} onClick={() => setLater(null)}>{trans('Now')}</button>
                                    <button type="button" className="cursor-pointer" disabled={busy} aria-pressed={later !== null} onClick={() => {
                                        setLater(Date.now());
                                        if (!runAt) setRunAt(tomorrowEarly());
                                    }}>{trans('Later')}</button>
                                </div>
                                {later !== null && (
                                    <Input type="datetime-local" value={runAt} onChange={(event) => setRunAt(event.target.value)} aria-label={trans('Starts')}
                                        min={localInput(new Date(later + 60_000))} max={localInput(new Date(later + 30 * 86_400_000))}
                                        className="w-auto max-w-full" disabled={busy} required />
                                )}
                                <AppButton size="sm" variant={rollingBack ? 'danger' : 'primary'} disabled={busy} onClick={update}>
                                    {rollingBack ? trans('Roll back') : trans('Update')}
                                </AppButton>
                            </>
                        ) : needsUpdater ? (
                            <AppButton size="sm" variant="primary" onClick={() => void copyCommand()}>
                                <Copy className="size-3.5" />
                                {trans('Copy command')}
                            </AppButton>
                        ) : null}
                        {(!state.available || !state.reached) && state.current !== 'dev' ? (
                            <AppButton size="sm" disabled={busy} onClick={checkNow}>
                                {trans('Check now')}
                            </AppButton>
                        ) : null}
                    </div>
                ) : null}
            </div>
            {needsUpdater ? (
                <div className="mt-3 rounded-[10px] border border-(--ds-border) bg-(--ds-code) px-4 py-3">
                    <ShellCommand command={UPDATE_COMMAND} />
                </div>
            ) : null}
            <InputError message={error ?? undefined} className="mt-3" />
        </Tile>
    );
}
