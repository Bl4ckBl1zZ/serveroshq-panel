/** resources/js/components/workspace/PanelUpdateTile.vue */
import { useEffect, useEffectEvent, useState } from 'react';
import InputError from '@/ui/components/InputError';
import AppButton from '@/ui/components/workspace/AppButton';
import ShellCommand from '@/ui/components/workspace/ShellCommand';
import Tile from '@/ui/components/workspace/Tile';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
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
    checkedAt: string | null;
    reached: boolean;
    updater: boolean;
    update: {
        id: number;
        version: string;
        from: string;
        status: 'requested' | 'running' | 'done' | 'failed';
        error: string | null;
        by: string | null;
        requestedAt: string;
        finishedAt: string | null;
    } | null;
};

// The updater runs from the server's cron. An install upgraded from before
// 1.4.0 gets it after its nightly backup, or straight away with this.
const UPDATE_COMMAND = 'serveros-panel upgrade && serveros-panel schedule';

export default function PanelUpdateTile({ state: initial }: { state: PanelUpdateState }) {
    const page = usePage<{ workspace: { slug: string } }>();

    const [state, setState] = useState<PanelUpdateState>(initial);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useWatch(initial, (next) => setState(next));

    const pending = state.update?.status === 'requested' || state.update?.status === 'running';

    const canUpdate = state.available && state.docker && state.updater && !pending;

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
        if (response?.ok && response.headers.get('content-type')?.includes('application/json')) {
            setState((await response.json()) as PanelUpdateState);
        }
    }

    function post(url: string): void {
        router.post(
            url,
            {},
            {
                preserveScroll: true,
                only: ['panelUpdate'],
                onStart: () => {
                    setBusy(true);
                    setError(null);
                },
                onError: (errors) => setError(errors.update ?? null),
                onFinish: () => setBusy(false),
            },
        );
    }

    function update(): void {
        if (
            !window.confirm(
                trans('Update ServerOS to :version? It backs up first, and the panel is unavailable for a minute or two while it restarts.', {
                    version: state.latest?.version ?? '',
                }),
            )
        ) {
            return;
        }
        post(onWorkspace(panelUpdateRoutes.store(page.props.workspace.slug)).url);
    }

    function checkNow(): void {
        post(onWorkspace(panelUpdateRoutes.check(page.props.workspace.slug)).url);
    }

    const tick = useEffectEvent(() => {
        if (pending && document.visibilityState === 'visible') {
            void poll();
        }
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
                {!pending ? (
                    <div className="flex items-center gap-1">
                        {state.available && state.latest?.url ? (
                            <a href={state.latest.url} target="_blank" rel="noopener" className={appButtonClasses('quiet', 'sm')}>
                                {trans('What’s new')}
                            </a>
                        ) : null}
                        {canUpdate ? (
                            <AppButton size="sm" variant="primary" disabled={busy} onClick={update}>
                                {trans('Update')}
                            </AppButton>
                        ) : needsUpdater ? (
                            <AppButton size="sm" variant="primary" onClick={() => void copyCommand()}>
                                <Copy className="size-3.5" />
                                {trans('Copy command')}
                            </AppButton>
                        ) : state.current !== 'dev' ? (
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
