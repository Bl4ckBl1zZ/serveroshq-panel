'use client';

/** resources/js/pages/auth/VerifyEmail.vue */
import TextLink from '@/ui/components/TextLink';
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head } from '@/ui/lib/inertia';
import { logout } from '@/ui/routes';
import { send } from '@/ui/routes/verification';

export default function VerifyEmail({ status }: { status?: string }) {
    return (
        <>
            <Head title={trans('Email verification')} />

            {status === 'verification-link-sent' ? (
                <div className="mb-4 rounded-lg bg-(--ds-green)/10 px-3 py-2 text-center text-[13px] font-medium text-(--ds-green)">
                    {' ' + trans('A new verification link has been sent to the email address you provided during registration.') + ' '}
                </div>
            ) : null}

            <Form {...send.form()} className="space-y-6 text-center">
                {({ processing }) => (
                    <>
                        <button className={appButtonClasses('secondary')} disabled={processing}>
                            {processing ? <Spinner /> : null}
                            {trans('Resend verification email') + ' '}
                        </button>

                        <TextLink href={logout()} as="button" className="mx-auto block text-sm">
                            {' ' + trans('Log out') + ' '}
                        </TextLink>
                    </>
                )}
            </Form>
        </>
    );
}

VerifyEmail.layout = () => ({
    title: trans('Email verification'),
    description: trans('Please verify your email address by clicking on the link we just emailed to you.'),
});
