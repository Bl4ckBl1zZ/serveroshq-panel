'use client';

/** resources/js/pages/auth/ConfirmPassword.vue */
import { usePasskeyVerify } from '@laravel/passkeys/react';
import { Eye, EyeOff, KeyRound, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link, router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { logout } from '@/ui/routes';
// Laravel\Passkeys PasskeyConfirmationController index / store.
import { confirmOptions, confirm as confirmStore } from '@/ui/routes/passkey';
import { store } from '@/ui/routes/password/confirm';

export default function ConfirmPassword() {
    const [showPassword, setShowPassword] = useState(false);

    const {
        verify: verifyPasskey,
        isLoading: passkeyBusy,
        error: passkeyError,
        isSupported: passkeySupported,
    } = usePasskeyVerify({
        routes: {
            options: confirmOptions().url,
            submit: confirmStore().url,
        },
        onSuccess: (response) => router.visit(response.redirect ?? '/dashboard'),
    });

    // A workspace that requires two-factor sends people here with a toast saying
    // why. Once they've confirmed and moved on, it no longer applies.
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            // Wait a tick so a StrictMode remount in development doesn't dismiss it.
            setTimeout(() => {
                if (!mounted.current) toast.dismiss('workspace-two-factor');
            }, 0);
        };
    }, []);

    return (
        <>
            <Head title={trans('Confirm it’s you')} />

            {passkeyError ? (
                <p role="alert" className="au-alert mt-0! mb-6">
                    {passkeyError}
                </p>
            ) : null}

            <Form {...store.form()} resetOnSuccess noValidate>
                {({ errors, processing }) => (
                    <>
                        <label htmlFor="password" className="sr-only">
                            {trans('Password')}
                        </label>
                        <div className="relative">
                            <input
                                id="password"
                                name="password"
                                type={showPassword ? 'text' : 'password'}
                                className="au-field pr-11"
                                placeholder={trans('Password')}
                                autoComplete="current-password"
                                required
                                autoFocus
                                aria-invalid={!!errors.password}
                                aria-describedby="password-error"
                            />
                            <button
                                type="button"
                                className="au-icon-btn"
                                aria-label={showPassword ? trans('Hide password') : trans('Show password')}
                                onClick={() => setShowPassword(!showPassword)}
                            >
                                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                            </button>
                        </div>
                        {errors.password ? (
                            <p id="password-error" className="au-error">
                                {errors.password}
                            </p>
                        ) : null}

                        <button type="submit" className="au-btn au-btn-primary mt-3" disabled={processing} data-test="confirm-password-button">
                            {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                            {trans('Confirm')}
                        </button>
                    </>
                )}
            </Form>

            {passkeySupported ? (
                <>
                    <p className="au-or">{trans('or')}</p>
                    <button type="button" className="au-btn au-btn-secondary" disabled={passkeyBusy} onClick={() => void verifyPasskey()}>
                        {passkeyBusy ? <LoaderCircle className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
                        {trans('Confirm with a passkey')}
                    </button>
                </>
            ) : null}

            <p className="au-foot">
                {trans('Not you?') + ' '}
                <Link href={logout.url()} method="post" as="button" className="au-link">
                    {trans('Sign out')}
                </Link>
            </p>
        </>
    );
}

ConfirmPassword.layout = () => ({
    title: trans('Confirm it’s you'),
    description: trans('This part of your account is sensitive, so sign in again to go on.'),
});
