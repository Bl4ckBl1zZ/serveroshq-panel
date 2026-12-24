'use client';

/** resources/js/pages/auth/SsoRequired.vue */
import { KeyRound, LoaderCircle } from 'lucide-react';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link } from '@/ui/lib/inertia';
import { logout } from '@/ui/routes';

type Props = {
    workspace: string;
    provider: string | null;
    email: string;
    switchUrl: string;
};

export default function SsoRequired({ email, switchUrl }: Props) {
    return (
        <>
            <Head title={trans('Continue with SSO')} />

            <Form action={switchUrl} method="post">
                {({ processing }) => (
                    <button type="submit" className="au-btn au-btn-primary" disabled={processing}>
                        {processing ? <LoaderCircle className="size-4 animate-spin" /> : <KeyRound className="size-4" strokeWidth={1.75} />}
                        {trans('Continue with SSO')}
                    </button>
                )}
            </Form>

            <p className="au-foot">
                {trans('You’re signed in as :email.', { email }) + ' '}
                <Link href={logout.url()} method="post" as="button" className="au-link">
                    {trans('Sign out')}
                </Link>
            </p>
        </>
    );
}

SsoRequired.layout = ({ workspace, provider }: Props) => ({
    title: trans('Sign in with SSO to open :workspace', { workspace }),
    description: provider
        ? trans(':workspace asks you to sign in with your company account, through :provider.', { workspace, provider })
        : trans(':workspace asks you to sign in with your company account.', { workspace }),
});
