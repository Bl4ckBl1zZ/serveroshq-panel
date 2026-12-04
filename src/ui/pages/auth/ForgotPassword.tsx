'use client';

/** resources/js/pages/auth/ForgotPassword.vue */
import InputError from '@/ui/components/InputError';
import TextLink from '@/ui/components/TextLink';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head } from '@/ui/lib/inertia';
import { login } from '@/ui/routes';
import { email } from '@/ui/routes/password';

export default function ForgotPassword({ status }: { status?: string }) {
    return (
        <>
            <Head title={trans('Forgot password')} />

            {status ? (
                <div className="mb-4 rounded-lg bg-(--ds-green)/10 px-3 py-2 text-center text-[13px] font-medium text-(--ds-green)">{status}</div>
            ) : null}

            <div className="space-y-6">
                <Form {...email.form()}>
                    {({ errors, processing }) => (
                        <>
                            <div className="grid gap-2">
                                <Label htmlFor="email">{trans('Email address')}</Label>
                                <Input id="email" type="email" name="email" autoComplete="off" autoFocus placeholder={trans('email@example.com')} />
                                <InputError message={errors.email} />
                            </div>

                            <div className="my-6 flex items-center justify-start">
                                <button className={appButtonClasses('primary', 'md', 'w-full')} disabled={processing} data-test="email-password-reset-link-button">
                                    {processing ? <Spinner /> : null}
                                    {trans('Email password reset link') + ' '}
                                </button>
                            </div>
                        </>
                    )}
                </Form>

                <div className="space-x-1 text-center text-[14px]/5 text-(--ds-text-muted)">
                    <span>{trans('Or, return to')}</span>
                    <TextLink href={login()}>{trans('log in')}</TextLink>
                </div>
            </div>
        </>
    );
}

ForgotPassword.layout = () => ({
    title: trans('Forgot password'),
    description: trans('Enter your email to receive a password reset link'),
});
