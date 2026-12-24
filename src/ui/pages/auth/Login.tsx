'use client';

/** resources/js/pages/auth/Login.vue */
import { usePasskeyVerify } from '@laravel/passkeys/react';
import { Eye, EyeOff, KeyRound, LoaderCircle, ScanFace } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ComponentType, MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import ContinueWithSso from '@/ui/components/ContinueWithSso';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import OAuthButtons from '@/ui/components/OAuthButtons';
import SsoSteer from '@/ui/components/SsoSteer';
import { packageModules } from '@/ui/extensions';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link, router, usePage } from '@/ui/lib/inertia';
import { shake } from '@/ui/lib/shake';
import { register } from '@/ui/routes';
import { store } from '@/ui/routes/login';
import { login as passkeyLogin, loginOptions as passkeyLoginOptions } from '@/ui/routes/passkey';
import { request } from '@/ui/routes/password';

// Sign in, as serveros.com's own sign-in page works: the email first, then "Continue with email" opens
// the password under it. A passkey signs in from the button in the email field (or its own button when
// it was used last time), and Google, GitHub and SSO sit under "or".

type Props = {
    status?: string;
    error?: string;
    canResetPassword: boolean;
    oauthProviders: string[];
    googleClientId?: string | null;
    lastUsed?: 'password' | 'passkey' | 'google' | 'github' | 'sso' | null;
};

const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/auth/Login');

export default function Login({ status, error, canResetPassword, oauthProviders, googleClientId, lastUsed }: Props) {
    const emailField = useRef<HTMLInputElement>(null);
    const passwordField = useRef<HTMLInputElement>(null);
    const [passwordOpen, setPasswordOpen] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [local, setLocal] = useState<{ email?: string; password?: string }>({});

    const {
        verify: verifyPasskey,
        isLoading: passkeyBusy,
        error: passkeyError,
        isSupported: passkeySupported,
    } = usePasskeyVerify({
        routes: {
            options: passkeyLoginOptions().url,
            submit: passkeyLogin({ query: { remember: 1 } }).url,
        },
        onSuccess: (response) => router.visit(response.redirect ?? '/dashboard'),
    });

    // No "or" when there's nothing under it.
    const page = usePage<{
        ssoSteer?: { workspace: string; url: string } | null;
        ssoSignIn?: boolean;
    }>();
    const hasOtherWays =
        oauthProviders.length > 0 || (page.props.ssoSignIn !== false && !page.props.ssoSteer) || (passkeySupported && lastUsed === 'passkey');

    function openPassword(): void {
        // The field is inert until it's open, so open it before focusing it.
        flushSync(() => setPasswordOpen(true));
        passwordField.current?.focus();
    }

    function check(event: MouseEvent<HTMLButtonElement>): void {
        const email = emailField.current;
        const errors: { email?: string; password?: string } = {};

        if (!email?.value.trim()) errors.email = trans('We need your email address.');
        else if (!email.validity.valid) errors.email = trans('That doesn’t look like an email address.');

        setLocal(errors);
        if (errors.email) {
            event.preventDefault();
            shake(email);
            return;
        }
        if (!passwordOpen) {
            event.preventDefault();
            openPassword();
            return;
        }
        if (!passwordField.current?.value) {
            event.preventDefault();
            setLocal({ password: trans('Enter your password.') });
            shake(passwordField.current);
        }
    }

    function onError(errors: Record<string, string>): void {
        shake(errors.email ? emailField.current : passwordField.current);
        openPassword();
    }

    function clear(field: 'email' | 'password'): void {
        if (local[field]) setLocal({ ...local, [field]: undefined });
    }

    return (
        <>
            <Head title={trans('Sign in')} />

            {status ? (
                <p role="status" className="au-notice mt-0! mb-6">
                    {status}
                </p>
            ) : null}
            {error ? (
                <p role="alert" className="au-alert mt-0! mb-6">
                    {error}
                </p>
            ) : null}
            {passkeyError ? (
                <p role="alert" className="au-alert mt-0! mb-6">
                    {passkeyError}
                </p>
            ) : null}
            <SsoSteer />
            <ExtensionSlot name="auth/Login/notices" parts={slotParts} />

            <Form {...store.form()} resetOnSuccess={['password']} noValidate onError={onError}>
                {({ errors, processing }) => (
                    <>
                        <input type="hidden" name="remember" value="1" />

                        <label htmlFor="email" className="sr-only">
                            {trans('Email address')}
                        </label>
                        <div className="relative">
                            <input
                                id="email"
                                ref={emailField}
                                name="email"
                                type="email"
                                className={'au-field' + (passkeySupported ? ' pr-11' : '')}
                                placeholder={trans('you@company.com')}
                                autoComplete="email webauthn"
                                autoCapitalize="off"
                                spellCheck="false"
                                required
                                aria-invalid={!!(local.email || errors.email)}
                                aria-describedby="email-error"
                                onInput={() => clear('email')}
                            />
                            {passkeySupported ? (
                                <button
                                    type="button"
                                    className="au-icon-btn"
                                    aria-label={trans('Sign in with a passkey')}
                                    disabled={passkeyBusy}
                                    onClick={() => void verifyPasskey()}
                                >
                                    {passkeyBusy ? <LoaderCircle className="size-4 animate-spin" /> : <ScanFace className="size-[18px]" />}
                                </button>
                            ) : null}
                        </div>
                        {(local.email ?? errors.email) ? (
                            <p id="email-error" className="au-error">
                                {local.email ?? errors.email}
                            </p>
                        ) : null}

                        {/* Opens after "Continue with email"; inert until then so Tab skips it */}
                        <div
                            className={
                                'grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ' +
                                (passwordOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')
                            }
                            inert={!passwordOpen}
                        >
                            <div className="-m-1 min-h-0 overflow-hidden p-1">
                                <div className="pt-3">
                                    <label htmlFor="password" className="sr-only">
                                        {trans('Password')}
                                    </label>
                                    <div className="relative">
                                        <input
                                            id="password"
                                            ref={passwordField}
                                            name="password"
                                            type={showPassword ? 'text' : 'password'}
                                            className="au-field pr-11"
                                            placeholder={trans('Password')}
                                            autoComplete="current-password"
                                            aria-invalid={!!(local.password || errors.password)}
                                            aria-describedby="password-error"
                                            onInput={() => clear('password')}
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
                                    <div className="mt-1.5 flex items-baseline gap-3">
                                        <p id="password-error" className="flex-1 text-[12px]/5 text-(--au-danger)">
                                            {local.password ?? errors.password}
                                        </p>
                                        {canResetPassword ? (
                                            <Link href={request.url()} className="au-quiet ml-auto shrink-0">
                                                {trans('Forgot your password?')}
                                            </Link>
                                        ) : null}
                                    </div>
                                </div>
                            </div>
                        </div>

                        <button type="submit" className="au-btn au-btn-primary mt-3" disabled={processing} data-test="login-button" onClick={check}>
                            {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                            {passwordOpen ? trans('Sign in') : trans('Continue with email')}
                            {lastUsed === 'password' && !passwordOpen ? <span className="au-pill">{trans('Last used')}</span> : null}
                        </button>
                    </>
                )}
            </Form>

            {hasOtherWays ? <p className="au-or">{trans('or')}</p> : null}

            <div className={'flex flex-col gap-3' + (hasOtherWays ? '' : ' hidden')}>
                <OAuthButtons providers={oauthProviders} googleClientId={googleClientId} lastUsed={lastUsed} />
                {passkeySupported && lastUsed === 'passkey' ? (
                    <button type="button" className="au-btn au-btn-secondary" disabled={passkeyBusy} onClick={() => void verifyPasskey()}>
                        {passkeyBusy ? <LoaderCircle className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
                        {trans('Sign in with a passkey')}
                        <span className="au-pill">{trans('Last used')}</span>
                    </button>
                ) : null}
                <ContinueWithSso lastUsed={lastUsed} />
                <ExtensionSlot parts={slotParts} name="auth/Login/sign-in-options" lastUsed={lastUsed} />
            </div>

            <p className="au-foot">
                {trans('New to ServerOS?') + ' '}
                <Link href={register.url()} className="au-link">
                    {trans('Create an account')}
                </Link>
            </p>
        </>
    );
}

Login.layout = () => ({
    title: trans('Sign in to ServerOS'),
    terms: true,
});
