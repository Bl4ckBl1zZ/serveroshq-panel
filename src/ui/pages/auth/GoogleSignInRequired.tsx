'use client';

/** resources/js/pages/auth/GoogleSignInRequired.vue */
import ProviderLogo from '@/ui/components/ProviderLogo';
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link } from '@/ui/lib/inertia';
import { logout } from '@/ui/routes';

type Props = {
    workspace: string;
    domains: string[];
    email: string;
    switchUrl: string;
};

export default function GoogleSignInRequired({ workspace, domains, email, switchUrl }: Props) {
    const domainList = domains.join(', ');

    return (
        <>
            <Head title={trans('Sign in with Google')} />

            <div className="flex flex-col gap-5 text-center">
                <div className="flex flex-col gap-1.5">
                    <h2 className="text-[15px]/5 font-medium text-(--ds-text)">{trans('Sign in with Google to open :workspace', { workspace })}</h2>
                    <p className="text-[13px]/5 text-(--ds-text-muted)">
                        {domains.length === 1
                            ? trans(':workspace asks you to sign in with Google using your :domain account.', { workspace, domain: domainList })
                            : trans(':workspace asks you to sign in with Google using an account on :domains.', { workspace, domains: domainList })}
                    </p>
                    <p className="text-[13px]/5 text-(--ds-text-faint)">{trans('You’re signed in as :email.', { email })}</p>
                </div>

                <Form action={switchUrl} method="post">
                    {({ processing }) => (
                        <button type="submit" className={appButtonClasses('primary', 'md', 'w-full')} disabled={processing}>
                            {processing ? <Spinner /> : <ProviderLogo provider="google" className="size-4" />}
                            {trans('Sign in with Google')}
                        </button>
                    )}
                </Form>

                <Link href={logout.url()} method="post" as="button" className="cursor-pointer text-[13px]/4 text-(--ds-text-muted) underline-offset-4 hover:underline">
                    {trans('Sign out')}
                </Link>
            </div>
        </>
    );
}

GoogleSignInRequired.layout = () => ({ title: '' });
