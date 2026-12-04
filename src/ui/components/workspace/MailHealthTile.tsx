/** resources/js/components/workspace/MailHealthTile.vue */
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import AppButton from '@/ui/components/workspace/AppButton';
import Tile from '@/ui/components/workspace/Tile';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import mailRoutes from '@/ui/routes/workspace/mail';

export type MailHealthState = {
    mailer: string;
    transport: string;
    routes: { mailer: string; transport: string; host: string | null }[];
    delivers: boolean;
    from: string | null;
    lastSentAt: string | null;
    failures: { id: number; mailer: string; error: string; at: string }[];
};

export default function MailHealthTile({ state }: { state: MailHealthState }) {
    const page = usePage<{ workspace: { slug: string } }>();

    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const headline = (() => {
        if (!state.delivers) {
            return trans('Email isn’t sent');
        }
        const latest = state.failures[0];
        if (latest && (!state.lastSentAt || new Date(latest.at) > new Date(state.lastSentAt))) {
            return trans('The last email failed');
        }

        return trans('Email is set up');
    })();

    const sendsThrough = state.routes.map((route) => (route.host ? `${route.mailer} (${route.host})` : route.mailer)).join(', ');

    const details: string[] = [];
    if (!state.delivers) {
        details.push(
            trans('MAIL_MAILER is :mailer, so emails are written to the log instead. Set it up as in Email in the self-hosting guide.', {
                mailer: state.mailer,
            }),
        );
    } else {
        details.push(state.transport === 'failover' ? trans('Tries :routes, in that order.', { routes: sendsThrough }) : trans('Sends through :routes.', { routes: sendsThrough }));
    }
    if (state.from) {
        details.push(trans('From :address.', { address: state.from }));
    }
    details.push(state.lastSentAt ? trans('Last sent :time.', { time: timeAgo(state.lastSentAt) }) : trans('Nothing sent since the panel started tracking it.'));

    function sendTest(): void {
        router.post(
            onWorkspace(mailRoutes.test(page.props.workspace.slug)).url,
            {},
            {
                preserveScroll: true,
                only: ['mailHealth'],
                onStart: () => {
                    setBusy(true);
                    setError(null);
                },
                onError: (errors) => setError(errors.mail ?? null),
                onFinish: () => setBusy(false),
            },
        );
    }

    return (
        <Tile id="email" title={trans('Email')} description={trans('How this install sends sign-in links, invites and alerts.')} icon="mail-fill">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex max-w-xl flex-col gap-1">
                    <h3 className="text-[13px]/5 font-medium">{headline}</h3>
                    <p className="text-[13px]/5 text-(--ds-text-muted)" suppressHydrationWarning>
                        {details.join(' ')}
                    </p>
                </div>
                <AppButton size="sm" disabled={busy} onClick={sendTest}>
                    {trans('Send test email')}
                </AppButton>
            </div>
            <InputError message={error ?? undefined} className="mt-3" />
            {state.failures.length ? (
                <div className="mt-4">
                    <h4 className="text-[13px]/5 font-medium">{trans('Recent failures')}</h4>
                    <table className="mt-2 w-full table-fixed text-[13px]/5">
                        <tbody>
                            {state.failures.map((failure) => (
                                <tr key={failure.id} className="border-t border-(--ds-border) align-top">
                                    <td className="w-28 py-2 pr-3 whitespace-nowrap text-(--ds-text-muted)" title={failure.at} suppressHydrationWarning>
                                        {timeAgo(failure.at)}
                                    </td>
                                    <td className="py-2 break-words">
                                        <span className="text-(--ds-text-muted)">{failure.mailer}:</span> {failure.error}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : null}
        </Tile>
    );
}
