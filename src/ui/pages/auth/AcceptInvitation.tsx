'use client';

/** resources/js/pages/auth/AcceptInvitation.vue */
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link } from '@/ui/lib/inertia';
import { dashboard, logout } from '@/ui/routes';
import { accept } from '@/ui/routes/invitations';

type Props = {
    token: string;
    status: 'valid' | 'invalid' | 'expired' | 'wrong-account';
    invitation: {
        email: string;
        role: string;
        workspace: string;
        host: string;
        invitedBy: string | null;
    } | null;
};

function titleFor(status: Props['status'], invitation: Props['invitation']): string {
    switch (status) {
        case 'valid':
            return trans('Join :workspace', {
                workspace: String(invitation?.workspace),
            });
        case 'expired':
            return trans('This invite has expired');
        case 'wrong-account':
            return trans('This invite is for someone else');
        default:
            return trans('This invite isn’t valid');
    }
}

export default function AcceptInvitation({ token, status, invitation }: Props) {
    const title = titleFor(status, invitation);

    return (
        <>
            <Head title={title} />

            <div className="flex flex-col gap-5 text-center">
                <div className="flex flex-col gap-1.5">
                    <h2 className="text-[15px]/5 font-medium text-(--ds-text)">{title}</h2>

                    {status === 'valid' && invitation ? (
                        <p className="text-[13px]/5 text-(--ds-text-muted)">
                            {trans(':value invited you to', {
                                value: invitation.invitedBy ?? trans('Someone'),
                            })}{' '}
                            <span className="text-(--ds-text)">{invitation.host}</span>{' '}
                            {trans('as :value :role.', {
                                value: invitation.role === 'Admin' ? 'an' : 'a',
                                role: invitation.role,
                            }) + ' '}
                        </p>
                    ) : status === 'wrong-account' && invitation ? (
                        <p className="text-[13px]/5 text-(--ds-text-muted)">
                            {' ' + trans('It was sent to')}{' '}
                            <span className="text-(--ds-text)">{invitation.email}</span>
                            {trans('. Sign in with that email to accept it.') + ' '}
                        </p>
                    ) : status === 'expired' ? (
                        <p className="text-[13px]/5 text-(--ds-text-muted)">
                            {' ' +
                                trans('Ask someone in :value to send a new one.', {
                                    value: invitation?.workspace ?? trans('the workspace'),
                                }) +
                                ' '}
                        </p>
                    ) : (
                        <p className="text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('It may have been revoked or already used.') + ' '}</p>
                    )}
                </div>

                {status === 'valid' ? (
                    <Form {...accept.form(token)}>
                        {({ processing }) => (
                            <button type="submit" className={appButtonClasses('primary', 'md', 'w-full')} disabled={processing}>
                                {processing ? <Spinner /> : null}
                                {trans('Accept invite') + ' '}
                            </button>
                        )}
                    </Form>
                ) : status === 'wrong-account' ? (
                    <Link href={logout.url()} method="post" as="button" className={appButtonClasses('secondary', 'md', 'w-full')}>
                        {' ' + trans('Sign out') + ' '}
                    </Link>
                ) : null}

                <Link href={dashboard.url()} className="text-[13px]/4 text-(--ds-text-muted) underline-offset-4 hover:underline">
                    {' ' + trans('Go to your workspace') + ' '}
                </Link>
            </div>
        </>
    );
}

AcceptInvitation.layout = () => ({ title: '' });
