'use client';

/** resources/js/pages/auth/AcceptInvitation.vue */
import { LoaderCircle } from 'lucide-react';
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

function titleFor({ status, invitation }: Props): string {
    switch (status) {
        case 'valid':
            return trans('Join :workspace', { workspace: String(invitation?.workspace) });
        case 'expired':
            return trans('This invite has expired');
        case 'wrong-account':
            return trans('This invite is for someone else');
        default:
            return trans('This invite isn’t valid');
    }
}

function descriptionFor({ status, invitation }: Props): string {
    switch (status) {
        case 'valid':
            return invitation
                ? `${trans(':value invited you to', { value: invitation.invitedBy ?? trans('Someone') })} ${invitation.host} ${trans('as :value :role.', { value: invitation.role === 'Admin' ? 'an' : 'a', role: invitation.role })}`
                : '';
        case 'wrong-account':
            return invitation ? `${trans('It was sent to')} ${invitation.email}${trans('. Sign in with that email to accept it.')}` : '';
        case 'expired':
            return trans('Ask someone in :value to send a new one.', { value: invitation?.workspace ?? trans('the workspace') });
        default:
            return trans('It may have been revoked or already used.');
    }
}

export default function AcceptInvitation(props: Props) {
    const { token, status } = props;

    return (
        <>
            <Head title={titleFor(props)} />

            {status === 'valid' ? (
                <Form {...accept.form(token)}>
                    {({ processing }) => (
                        <button type="submit" className="au-btn au-btn-primary" disabled={processing}>
                            {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                            {trans('Accept invite') + ' '}
                        </button>
                    )}
                </Form>
            ) : status === 'wrong-account' ? (
                <Link href={logout.url()} method="post" as="button" className="au-btn au-btn-secondary">
                    {trans('Sign out')}
                </Link>
            ) : null}

            <p className="au-foot">
                <Link href={dashboard.url()} className="au-link">
                    {trans('Go to your workspace')}
                </Link>
            </p>
        </>
    );
}

AcceptInvitation.layout = (props: Props) => ({ title: titleFor(props), description: descriptionFor(props) });
