'use client';

/** resources/js/pages/auth/SsoRequired.vue */
import { KeyRound } from 'lucide-react';
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link } from '@/ui/lib/inertia';
import { logout } from '@/ui/routes';

type Props = {
    workspace: string;
    provider: string | null;
    email: string;
    switchUrl: string;
};

export default function SsoRequired({ workspace, provider, email, switchUrl }: Props) {
    return (
        <>
            <Head title={trans('Continue with SSO')} />

            <div className="flex flex-col gap-5 text-center">
                <div className="flex flex-col gap-1.5">
                    <h2 className="text-[15px]/5 font-medium text-(--ds-text)">{trans('Sign in with SSO to open :workspace', { workspace })}</h2>
                    <p className="text-[13px]/5 text-(--ds-text-muted)">
                        {provider
                            ? trans(':workspace asks you to sign in with your company account, through :provider.', { workspace, provider })
                            : trans(':workspace asks you to sign in with your company account.', { workspace })}
                    </p>
                    <p className="text-[13px]/5 text-(--ds-text-faint)">{trans('You’re signed in as :email.', { email })}</p>
                </div>

                <Form action={switchUrl} method="post">
                    {({ processing }) => (
                        <button type="submit" className={appButtonClasses('primary', 'md', 'w-full')} disabled={processing}>
                            {processing ? <Spinner /> : <KeyRound className="size-4" strokeWidth={1.75} />}
                            {trans('Continue with SSO')}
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

SsoRequired.layout = () => ({ title: '' });
