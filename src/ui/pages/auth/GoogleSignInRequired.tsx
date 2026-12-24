'use client';

/** resources/js/pages/auth/GoogleSignInRequired.vue */
import { LoaderCircle } from 'lucide-react';
import ProviderLogo from '@/ui/components/ProviderLogo';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link } from '@/ui/lib/inertia';
import { logout } from '@/ui/routes';

type Props = {
    workspace: string;
    domains: string[];
    email: string;
    switchUrl: string;
};

export default function GoogleSignInRequired({ email, switchUrl }: Props) {
    return (
        <>
            <Head title={trans('Sign in with Google')} />

            <Form action={switchUrl} method="post">
                {({ processing }) => (
                    <button type="submit" className="au-btn au-btn-primary" disabled={processing}>
                        {processing ? <LoaderCircle className="size-4 animate-spin" /> : <ProviderLogo provider="google" className="size-4" />}
                        {trans('Sign in with Google')}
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

GoogleSignInRequired.layout = ({ workspace, domains }: Props) => ({
    title: trans('Sign in with Google to open :workspace', { workspace }),
    description:
        domains.length === 1
            ? trans(':workspace asks you to sign in with Google using your :domain account.', { workspace, domain: domains[0] })
            : trans(':workspace asks you to sign in with Google using an account on :domains.', { workspace, domains: domains.join(', ') }),
});
