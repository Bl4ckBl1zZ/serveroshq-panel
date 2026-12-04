/** resources/js/pages/workspace/SshAccessApproval.vue */
import { useState } from 'react';
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import { dayMonth } from '@/ui/components/machines/access/access';
import ViewingAsFrame from '@/ui/layouts/ViewingAsFrame';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import accessRoutes from '@/ui/routes/workspace/machines/access';

type Props = {
    workspace: { name: string; slug: string };
    machine: {
        id: number;
        name: string;
        provider: string | null;
        iconUrl: string | null;
    };
    access: {
        id: number;
        state: string;
        name: string;
        email: string | null;
        avatar: string | null;
        external: boolean;
        mine: boolean;
        login: string;
        keyType: string | null;
        fingerprint: string | null;
        comment: string | null;
        note: string | null;
        requestedAt: string | null;
        expiresAt: string | null;
        decidedBy: string | null;
        decidedAt: string | null;
        error: string | null;
    };
    viewer: { email: string };
    canDecide: boolean;
    accessUrl: string;
};

type Row = { key: string; label: string; value: string; mono?: boolean };

function capitalise(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

export default function SshAccessApproval({ workspace, machine, access, viewer, canDecide, accessUrl }: Props) {
    const [busy, setBusy] = useState<'approve' | 'decline' | null>(null);
    const [error, setError] = useState<string | null>(null);

    const waiting = access.state === 'requested';

    const heading = (() => {
        if (waiting) {
            return canDecide ? trans('Approve this SSH access?') : trans('Waiting for approval');
        }

        return (
            (
                {
                    declined: trans('This request was turned down'),
                    removed: trans('This access was removed'),
                } as Record<string, string>
            )[access.state] ?? trans('This request was approved')
        );
    })();

    const outcome = (() => {
        const by = access.decidedBy;
        const when = dayMonth(access.decidedAt);
        switch (access.state) {
            case 'requested':
                return null;
            case 'declined':
                return by
                    ? trans(':name turned it down on :date.', {
                          name: by,
                          date: when,
                      })
                    : trans('It was turned down.');
            case 'removed':
                return trans('The key is no longer on :name.', {
                    name: machine.name,
                });
            case 'failed':
                return (
                    access.error ??
                    trans(':name couldn’t add the key.', {
                        name: machine.name,
                    })
                );
            case 'active':
                return by
                    ? trans(':name approved it on :date. The key is on :machine.', {
                          name: by,
                          date: when,
                          machine: machine.name,
                      })
                    : trans('The key is on :machine.', {
                          machine: machine.name,
                      });
            default:
                return by
                    ? trans(':name approved it. ServerOS is adding the key.', {
                          name: by,
                      })
                    : trans('ServerOS is adding the key.');
        }
    })();

    const rows = (
        [
            {
                key: 'machine',
                label: trans('Machine'),
                value: trans(':machine in :workspace', {
                    machine: machine.name,
                    workspace: workspace.name,
                }),
            },
            {
                key: 'login',
                label: trans('Logs in as'),
                value: access.login,
                mono: true,
            },
            {
                key: 'key',
                label: trans('Key'),
                value: [access.keyType, access.comment].filter(Boolean).join(' · '),
            },
            {
                key: 'from',
                label: trans('Asked by'),
                value: access.email ? `${access.name} (${access.email})` : access.name,
            },
            {
                key: 'asked',
                label: trans('Asked'),
                value: capitalise(timeAgo(access.requestedAt)),
            },
            {
                key: 'ends',
                label: trans('Access ends'),
                value: access.expiresAt ? dayMonth(access.expiresAt) : trans('When someone removes it'),
            },
            access.note ? { key: 'note', label: trans('Note'), value: access.note } : null,
        ] as (Row | null)[]
    ).filter((row): row is Row => row !== null);

    const fingerprintLines = (() => {
        const fingerprint = access.fingerprint;
        if (!fingerprint) return [trans('No key yet')];
        const half = Math.ceil(fingerprint.length / 2);

        return [fingerprint.slice(0, half), fingerprint.slice(half)];
    })();

    function decide(action: 'approve' | 'decline'): void {
        if (busy) return;
        setBusy(action);
        setError(null);
        router.post(
            onWorkspace(
                accessRoutes[action]({
                    workspace: workspace.slug,
                    machine: machine.id,
                    access: access.id,
                }),
            ).url,
            {},
            {
                preserveScroll: true,
                onError: (errors) => setError(Object.values(errors)[0] ?? trans('That didn’t work. Try again.')),
                onFinish: () => setBusy(null),
            },
        );
    }

    return (
        <>
            <Head title={trans('SSH access')} />

            <main className="flex min-h-svh flex-col items-center justify-center gap-7 bg-surface-main px-4 py-10 font-ui text-fg-primary">
                <div className="flex items-center gap-2.5">
                    <span className="flex h-[18px] w-[15.93px] shrink-0 text-fg-primary" aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                    <span className="text-[15px]/5 font-medium tracking-[-0.005em] text-fg-primary">ServerOS</span>
                </div>

                <section
                    className="flex w-full max-w-[420px] flex-col gap-[18px] rounded-[14px] border-[0.5px] border-edge-control bg-surface-canvas px-6 pt-6 pb-[22px] shadow-[0_12px_32px_-12px_rgb(0_0_0/0.4),0_1px_2px_rgb(0_0_0/0.5)]"
                    aria-labelledby="ssh-approval-title"
                >
                    <div className="flex flex-col gap-1">
                        <h1 id="ssh-approval-title" className="text-[18px]/[26px] font-medium tracking-[-0.015em] text-fg-primary">
                            {heading}
                        </h1>
                        <p className="text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">{trans('Signed in as :email', { email: viewer.email })}</p>
                    </div>

                    <div className="flex flex-col items-center gap-1 rounded-[10px] border-[0.5px] border-edge-card bg-surface-field px-3 pt-3.5 pb-3 text-center shadow-field">
                        {fingerprintLines.map((line, index) => (
                            <p key={index} className="font-ui-mono text-[17px]/6 tracking-[0.04em] text-fg-primary">
                                {line}
                            </p>
                        ))}
                        <p className="mt-0.5 text-[12px]/4 tracking-[-0.005em] text-fg-muted">{trans('Check it matches their key’s fingerprint')}</p>
                    </div>

                    <dl className="flex flex-col gap-2.5">
                        {rows.map((row) => (
                            <div key={row.key} className="flex items-center gap-2">
                                <dt className="min-w-0 flex-1 text-[13px]/5 tracking-[-0.005em] text-fg-muted">{row.label}</dt>
                                <dd className={cn('flex min-w-0 items-center gap-2 text-right text-fg-primary', row.mono ? 'font-ui-mono text-[12px]/5' : 'text-[13px]/5 tracking-[-0.005em]')}>
                                    {row.key === 'machine' && machine.iconUrl ? (
                                        <img src={machine.iconUrl} alt="" className="size-3.5 rounded-[3px] object-cover" />
                                    ) : row.key === 'machine' && machine.provider ? (
                                        <BrandLogo name={machine.provider} size={14} />
                                    ) : null}
                                    {/* Times and dates follow the browser's clock and locale. */}
                                    <span className="truncate" suppressHydrationWarning>
                                        {row.value}
                                    </span>
                                </dd>
                            </div>
                        ))}
                    </dl>

                    {waiting && canDecide ? (
                        <div className="flex gap-2">
                            <DashButton className="flex-1" block label={trans('Deny')} loading={busy === 'decline'} disabled={busy !== null} onClick={() => decide('decline')} />
                            <DashButton className="flex-1" block variant="primary" label={trans('Approve')} loading={busy === 'approve'} disabled={busy !== null} onClick={() => decide('approve')} />
                        </div>
                    ) : outcome ? (
                        <p
                            className={cn('rounded-[8px] border-[0.5px] border-edge-card px-3 py-2.5 text-[13px]/5 tracking-[-0.005em]', access.state === 'failed' ? 'text-status-down' : 'text-fg-secondary')}
                            suppressHydrationWarning
                        >
                            {outcome}
                        </p>
                    ) : null}

                    {error ? (
                        <p className="text-center text-[12px]/4 text-status-down" role="alert">
                            {error}
                        </p>
                    ) : null}

                    <p className="text-center text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                        {waiting && canDecide ? (
                            trans('Only approve a key you expect. It works until someone removes it.')
                        ) : waiting ? (
                            trans('An owner or admin of :workspace decides. You get an email either way.', { workspace: workspace.name })
                        ) : (
                            <Link href={accessUrl} className="underline underline-offset-2 hover:text-fg-primary">
                                {trans('See who has access to :name', {
                                    name: machine.name,
                                })}
                            </Link>
                        )}
                    </p>
                </section>

                <p className="flex items-center gap-1.5 text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                    <span className={cn('size-1.5 rounded-full', canDecide ? 'bg-status-live' : 'bg-status-pending')} />
                    {canDecide
                        ? trans('You can answer this because you manage members of :workspace.', {
                              workspace: workspace.name,
                          })
                        : trans('This is your request.')}
                </p>
            </main>
        </>
    );
}

SshAccessApproval.layout = ViewingAsFrame;
