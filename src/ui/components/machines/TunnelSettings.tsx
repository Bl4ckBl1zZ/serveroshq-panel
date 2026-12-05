/** resources/js/components/machines/TunnelSettings.vue */
import { useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { SolarCopy as Copy } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import tunnelRoutes from '@/ui/routes/workspace/machines/tunnel';

export type TunnelSettingsProps = {
    supported: boolean;
    since: string;
    current: {
        provider: string;
        tunnel_id: string | null;
        state: string;
        plain_http: boolean;
        since: string;
    } | null;
    target: string | null;
    changing: string | null;
};

type Props = {
    machineId: number;
    machineName: string;
    tunnel: TunnelSettingsProps;
    canManage: boolean;
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

async function copy(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        toast.success(trans('Copied.'));
    } catch {
        toast.error(trans('Couldn’t copy. Select it and copy it yourself.'));
    }
}

/** Jobs being followed, so a tray mounted again joins a follow that outlived the last one. */
const following = new Map<string, Promise<void>>();

/** Which way a finished tunnel job went: the one sent, or for an unknown one, the tunnel it left behind. */
export function finishedDirection(action: 'up' | 'down' | null, job: { tunnel?: { state?: string } | null }): 'up' | 'down' {
    if (action) return action;

    return job.tunnel?.state === 'connected' ? 'up' : 'down';
}

export default function TunnelSettings({ machineId, machineName, tunnel, canManage }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    const [token, setToken] = useState('');
    const [busy, setBusyState] = useState<'up' | 'down' | null>(null);
    const busyNow = useRef<'up' | 'down' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const poll = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const mounted = useRef(false);

    function setBusy(value: 'up' | 'down' | null): void {
        busyNow.current = value;
        setBusyState(value);
    }

    const live = useRef({ machineName, slug });
    useEffect(() => {
        live.current = { machineName, slug };
    });

    const connected = tunnel.current?.state === 'connected';
    const showForm = canManage && (!connected || editing);

    /** `action` is null for a job found on mount: its direction is read from the tunnel it left. */
    function follow(jobId: string, action: 'up' | 'down' | null): Promise<void> {
        const running = following.get(jobId);
        if (running) return running;
        let tries = 0;

        const followed = new Promise<void>((resolve, reject) => {
            const check = async () => {
                try {
                    const response = await fetch(
                        onWorkspace(
                            tunnelRoutes.show({
                                workspace: live.current.slug,
                                machine: machineId,
                                job: jobId,
                            }),
                        ).url,
                        {
                            credentials: 'same-origin',
                            headers: { Accept: 'application/json' },
                        },
                    );
                    const job = await response.json();
                    if (job.state === 'succeeded') {
                        toast.success(
                            finishedDirection(action, job) === 'up'
                                ? trans(':name is connected to the tunnel. Its apps answer over plain HTTP, and Cloudflare does HTTPS.', { name: live.current.machineName })
                                : trans('The tunnel is off :name. Its apps get their own certificates again.', { name: live.current.machineName }),
                        );
                        if (!mounted.current) {
                            resolve();

                            return;
                        }
                        router.reload({
                            only: ['tunnel'],
                            onFinish: () => resolve(),
                        });

                        return;
                    }
                    if (['failed', 'refused', 'timed_out', 'cancelled', 'stale'].includes(job.state)) {
                        reject(new Error(jobReason(job.error, trans('The machine didn’t change the tunnel. Try again.'))));

                        return;
                    }
                    // Installing cloudflared can take a few minutes.
                    if (++tries >= 300) {
                        reject(new Error(trans('The machine is taking a while. The tunnel will show here when it’s done.')));

                        return;
                    }
                    poll.current = setTimeout(check, 2000);
                } catch (e) {
                    reject(e);
                }
            };
            poll.current = setTimeout(check, 1000);
        });
        following.set(jobId, followed);
        const done = () => following.delete(jobId);
        followed.then(done, done);

        return followed;
    }

    /** A failure shows in the tray, or as a toast once the tray is gone. */
    function failed(e: unknown): void {
        if (!mounted.current) toast.error(errorMessage(e));
        setError(errorMessage(e));
    }

    async function send(action: 'up' | 'down'): Promise<void> {
        if (busyNow.current) return;
        setBusy(action);
        setError(null);

        try {
            const args = {
                workspace: slug,
                machine: machineId,
            };
            const response = await fetch(onWorkspace(action === 'up' ? tunnelRoutes.store(args) : tunnelRoutes.destroy(args)).url, {
                method: action === 'up' ? 'POST' : 'DELETE',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: action === 'up' ? JSON.stringify({ token }) : undefined,
            });
            const body = await response.json().catch(() => ({}));
            if (response.status !== 202) {
                throw new Error(describe(response.status, body));
            }
            await follow(body.jobId, action);
            setToken('');
            setEditing(false);
        } catch (e) {
            failed(e);
        } finally {
            setBusy(null);
        }
    }

    // Vue's onMounted / onBeforeUnmount. Leaving keeps following a change the
    // machine is making, so its result still shows.
    useEffect(() => {
        mounted.current = true;
        const start = setTimeout(() => {
            if (!tunnel.changing) return;
            setBusy('up');
            follow(tunnel.changing, null)
                .catch(failed)
                .finally(() => setBusy(null));
        }, 0);

        return () => {
            mounted.current = false;
            clearTimeout(start);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
        <DashTray
            panelClass="gap-1 px-[18px] pt-3 pb-1"
            icon="lock-fill"
            title={trans('Cloudflare Tunnel')}
            actions={
                connected ? (
                    <span className="flex items-center gap-1.5 text-[12px]/4 text-fg-secondary">
                        <span className="size-1.5 rounded-full bg-status-live" aria-hidden="true" />
                        {trans('Connected')}
                    </span>
                ) : undefined
            }
        >
            <SettingsRow
                label={trans('Serve apps through a tunnel')}
                hint={trans(
                    'Serve the apps on :name through a Cloudflare Tunnel, so it needs no open ports for them. Cloudflare does HTTPS, and the machine answers each app’s domain over plain HTTP.',
                    { name: machineName },
                )}
            />

            {!tunnel.supported ? (
                <SettingsRow
                    label={trans('Needs a newer daemon')}
                    hint={trans('Update the ServerOS daemon on :name to :version or later to use a tunnel.', { name: machineName, version: tunnel.since })}
                />
            ) : (
                <>
                    {connected ? (
                        <>
                            {tunnel.target ? (
                                <SettingsRow
                                    label={trans('Point domains at')}
                                    hint={trans(
                                        'In Cloudflare, add a published application in the tunnel’s Routes for each app’s domain (or one for *.yourdomain.com), with the service URL http://localhost:80. If you add DNS records yourself, make each one a proxied CNAME to this name.',
                                    )}
                                >
                                    <span className="flex max-w-80 min-w-0 items-center gap-2 font-ui-mono text-[12px]/4 text-fg-primary">
                                        <span className="truncate">{tunnel.target}</span>
                                        <button type="button" className="shrink-0 cursor-pointer text-fg-muted hover:text-fg-primary" aria-label={trans('Copy')} onClick={() => void copy(tunnel.target!)}>
                                            <Copy className="size-3.5" aria-hidden="true" />
                                        </button>
                                    </span>
                                </SettingsRow>
                            ) : null}
                            {canManage && !editing ? (
                                <SettingsRow label={trans('Token')} hint={trans('Deploy apps with their domain as usual.')}>
                                    <DashButton size="sm" label={trans('Use another token')} disabled={busy !== null} onClick={() => setEditing(true)} />
                                    <DashButton
                                        size="sm"
                                        className="text-status-down!"
                                        label={trans('Take the tunnel off')}
                                        loading={busy === 'down'}
                                        disabled={busy !== null}
                                        onClick={() => void send('down')}
                                    />
                                </SettingsRow>
                            ) : null}
                        </>
                    ) : null}

                    {showForm ? (
                        <SettingsRow
                            stack
                            error={error}
                            labelSlot={
                                !connected ? (
                                    <ol className="flex list-decimal flex-col gap-1 pl-4 text-[12px]/4 text-fg-muted">
                                        <li>{trans('In Cloudflare, open Networking › Tunnels and create a tunnel with Cloudflared.')}</li>
                                        <li>
                                            {trans('Copy its install command (or just the token at the end of it) and paste it below. ServerOS installs cloudflared on :name and runs it.', {
                                                name: machineName,
                                            })}
                                        </li>
                                        <li>{trans('In the tunnel’s Routes, add a published application for your apps, like *.example.com, with the service URL http://localhost:80.')}</li>
                                    </ol>
                                ) : null
                            }
                        >
                            <form
                                className="flex w-full flex-wrap items-center gap-2"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    void send('up');
                                }}
                            >
                                <label className="dash-field min-w-60 flex-1">
                                    <span className="sr-only">{trans('Tunnel token')}</span>
                                    <input
                                        value={token}
                                        onChange={(event) => setToken(event.target.value)}
                                        type="password"
                                        autoComplete="off"
                                        spellCheck={false}
                                        placeholder={trans('eyJhIjoi… or the whole install command')}
                                        disabled={busy !== null}
                                    />
                                </label>
                                {editing ? <DashButton label={trans('Cancel')} disabled={busy !== null} onClick={() => setEditing(false)} /> : null}
                                <DashButton
                                    type="submit"
                                    label={busy === 'up' ? trans('Connecting…') : trans('Connect the tunnel')}
                                    loading={busy === 'up'}
                                    disabled={busy !== null || token.trim() === ''}
                                />
                            </form>
                        </SettingsRow>
                    ) : error ? (
                        <p className="py-2.5 text-[12px]/4 text-status-down" role="alert">
                            {error}
                        </p>
                    ) : null}
                </>
            )}
        </DashTray>
    );
}
