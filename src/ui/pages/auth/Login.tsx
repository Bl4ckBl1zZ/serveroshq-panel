'use client';

/** resources/js/pages/auth/Login.vue */
import { useState } from 'react';
import type { ComponentType, MouseEvent } from 'react';
import AuthDivider from '@/ui/components/AuthDivider';
import ContinueWithSso from '@/ui/components/ContinueWithSso';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import InputError from '@/ui/components/InputError';
import LastUsedPill from '@/ui/components/LastUsedPill';
import OAuthButtons from '@/ui/components/OAuthButtons';
import PasskeyVerify from '@/ui/components/PasskeyVerify';
import PasswordInput from '@/ui/components/PasswordInput';
import SsoSteer from '@/ui/components/SsoSteer';
import TextLink from '@/ui/components/TextLink';
import { Checkbox } from '@/ui/components/ui/checkbox';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { Spinner } from '@/ui/components/ui/spinner';
import { packageModules } from '@/ui/extensions';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head } from '@/ui/lib/inertia';
import { shake } from '@/ui/lib/shake';
import { register } from '@/ui/routes';
import { store } from '@/ui/routes/login';
import { login as passkeyLogin, loginOptions as passkeyLoginOptions } from '@/ui/routes/passkey';
import { request } from '@/ui/routes/password';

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
    const [local, setLocal] = useState<{ email?: string; password?: string }>({});

    function check(event: MouseEvent<HTMLButtonElement>): void {
        const email = document.getElementById('email') as HTMLInputElement | null;
        const password = document.getElementById('password') as HTMLInputElement | null;
        const errors: { email?: string; password?: string } = {};

        if (!email?.value.trim()) errors.email = trans('We need your email address.');
        else if (!email.validity.valid) errors.email = trans('That doesn’t look like an email address.');
        if (!password?.value) errors.password = trans('Enter your password.');

        setLocal(errors);
        if (errors.email || errors.password) {
            event.preventDefault();
            shake(errors.email ? email : password);
        }
    }

    function onError(errors: Record<string, string>): void {
        shake(document.getElementById(errors.email ? 'email' : 'password') as HTMLInputElement | null);
    }

    function clear(field: 'email' | 'password'): void {
        if (local[field]) setLocal({ ...local, [field]: undefined });
    }

    return (
        <>
            <Head title={trans('Sign in')} />

            {status ? (
                <div className="mb-4 rounded-lg bg-(--ds-green)/10 px-3 py-2 text-center text-[13px] font-medium text-(--ds-green)">{status}</div>
            ) : null}
            {error ? (
                <div role="alert" className="mb-4 rounded-lg bg-(--ds-red)/10 px-3 py-2 text-center text-[13px] font-medium text-(--ds-red)">
                    {error}
                </div>
            ) : null}
            <SsoSteer />
            <ExtensionSlot name="auth/Login/notices" parts={slotParts} />

            <div className="grid gap-2">
                <OAuthButtons providers={oauthProviders} googleClientId={googleClientId} lastUsed={lastUsed} />
                <PasskeyVerify
                    routes={{
                        options: passkeyLoginOptions(),
                        submit: passkeyLogin({ query: { remember: 1 } }),
                    }}
                    hideSeparator
                    lastUsed={lastUsed === 'passkey'}
                />
                <ContinueWithSso lastUsed={lastUsed} />
                <ExtensionSlot parts={slotParts} name="auth/Login/sign-in-options" lastUsed={lastUsed} />
            </div>
            <AuthDivider />

            <Form {...store.form()} resetOnSuccess={['password']} noValidate onError={onError} className="flex flex-col gap-6">
                {({ errors, processing }) => (
                    <>
                        <div className="grid gap-6">
                            <div className="grid gap-2">
                                <div className="flex items-center gap-2">
                                    <Label htmlFor="email">{trans('Email address')}</Label>
                                    {lastUsed === 'password' ? <LastUsedPill className="-my-0.5" /> : null}
                                </div>
                                <Input
                                    id="email"
                                    type="email"
                                    name="email"
                                    required
                                    autoFocus
                                    tabIndex={1}
                                    autoComplete="email"
                                    placeholder={trans('email@example.com')}
                                    aria-invalid={!!(local.email || errors.email)}
                                    onInput={() => clear('email')}
                                />
                                <InputError message={local.email ?? errors.email} />
                            </div>

                            <div className="grid gap-2">
                                <div className="flex items-center justify-between">
                                    <Label htmlFor="password">{trans('Password')}</Label>
                                    {canResetPassword ? (
                                        <TextLink href={request()} className="text-[12px] text-(--ds-text-muted) hover:text-(--ds-text)" tabIndex={5}>
                                            {' ' + trans('Forgot your password?') + ' '}
                                        </TextLink>
                                    ) : null}
                                </div>
                                <PasswordInput
                                    id="password"
                                    name="password"
                                    required
                                    tabIndex={2}
                                    autoComplete="current-password"
                                    placeholder={trans('Password')}
                                    aria-invalid={!!(local.password || errors.password)}
                                    onInput={() => clear('password')}
                                />
                                <InputError message={local.password ?? errors.password} />
                            </div>

                            <div className="flex items-center justify-between">
                                <Label htmlFor="remember" className="flex items-center space-x-3">
                                    <Checkbox id="remember" name="remember" tabIndex={3} />
                                    <span>{trans('Remember me')}</span>
                                </Label>
                            </div>

                            <button
                                className={appButtonClasses('primary', 'md', 'mt-4 w-full')}
                                type="submit"
                                tabIndex={4}
                                disabled={processing}
                                data-test="login-button"
                                onClick={check}
                            >
                                {processing ? <Spinner /> : null}
                                {trans('Sign in') + ' '}
                            </button>
                        </div>

                        <div className="text-center text-[14px]/5 text-(--ds-text-muted)">
                            {' ' + trans('New to ServerOS?')}{' '}
                            <TextLink href={register()} tabIndex={5}>
                                {trans('Create an account')}
                            </TextLink>
                        </div>
                    </>
                )}
            </Form>
        </>
    );
}

Login.layout = () => ({
    title: trans('Sign in'),
    description: trans('Welcome back. Sign in to continue.'),
});
