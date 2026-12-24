'use client';

/** resources/js/pages/auth/ForgotPassword.vue */
import { LoaderCircle } from 'lucide-react';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link } from '@/ui/lib/inertia';
import { login } from '@/ui/routes';
import { email } from '@/ui/routes/password';

export default function ForgotPassword({ status }: { status?: string }) {
    return (
        <>
            <Head title={trans('Forgot your password?')} />

            {status ? (
                <p role="status" className="au-notice mt-0! mb-6">
                    {status}
                </p>
            ) : null}

            <Form {...email.form()} noValidate>
                {({ errors, processing }) => (
                    <>
                        <label htmlFor="email" className="sr-only">
                            {trans('Email address')}
                        </label>
                        <input
                            id="email"
                            name="email"
                            type="email"
                            className="au-field"
                            placeholder={trans('email@example.com')}
                            autoComplete="email"
                            autoCapitalize="off"
                            spellCheck="false"
                            autoFocus
                            required
                            aria-invalid={!!errors.email}
                            aria-describedby="email-error"
                        />
                        {errors.email ? (
                            <p id="email-error" className="au-error">
                                {errors.email}
                            </p>
                        ) : null}

                        <button type="submit" className="au-btn au-btn-primary mt-3" disabled={processing} data-test="email-password-reset-link-button">
                            {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                            {trans('Send reset link')}
                        </button>
                    </>
                )}
            </Form>

            <p className="au-foot">
                {trans('Remembered it?') + ' '}
                <Link href={login.url()} className="au-link">
                    {trans('Sign in')}
                </Link>
            </p>
        </>
    );
}

ForgotPassword.layout = () => ({
    title: trans('Forgot your password?'),
    description: trans('Enter your email and we’ll send you a link to reset it.'),
});
