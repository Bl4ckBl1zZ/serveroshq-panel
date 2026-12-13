'use client';

/** resources/js/pages/auth/SsoLink.vue */
import { usePasskeyVerify } from '@laravel/passkeys/react';
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import PasswordInput from '@/ui/components/PasswordInput';
import TextLink from '@/ui/components/TextLink';
import { Input } from '@/ui/components/ui/input';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import { Label } from '@/ui/components/ui/label';
import { Separator } from '@/ui/components/ui/separator';
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head } from '@/ui/lib/inertia';
import { SolarKeyRound as KeyRound } from '@/ui/lib/solarAuthIcons';
import { login } from '@/ui/routes';
import { request } from '@/ui/routes/password';
import { code as linkCode, passkey as linkPasskey, passkeyOptions as linkPasskeyOptions, password as linkPassword } from '@/ui/routes/sso/link';

type Props = {
    email: string;
    workspace: string;
    connection: string;
    stage: 'password' | 'code';
};

export default function SsoLink({ email, workspace, connection, stage }: Props) {
    const [code, setCode] = useState('');
    const [recovery, setRecovery] = useState(false);

    // A full page load, not an Inertia visit: the workspace may be on another domain.
    const {
        verify,
        isLoading: passkeyLoading,
        error: passkeyError,
        isSupported: passkeySupported,
    } = usePasskeyVerify({
        routes: {
            options: linkPasskeyOptions.url(),
            submit: linkPasskey.url(),
        },
        onSuccess: (response) => {
            window.location.assign(response.redirect ?? login.url());
        },
    });

    return (
        <>
            <Head title={trans('Link your ServerOS account')} />

            <div className="flex flex-col gap-5">
                <p className="text-center text-[13px]/5 text-(--ds-text-muted)">
                    {trans(':email already has a ServerOS account. Sign in to it once to link it to :connection at :workspace. After that, SSO signs you straight in.', {
                        email,
                        connection,
                        workspace,
                    })}
                </p>

                {stage === 'password' ? (
                    <>
                        {passkeySupported ? (
                            <div className="grid gap-2">
                                <button type="button" className={appButtonClasses('secondary', 'md', 'w-full')} disabled={passkeyLoading} onClick={() => void verify()}>
                                    {passkeyLoading ? <Spinner /> : <KeyRound className="h-4 w-4" />}
                                    {trans('Use a passkey')}
                                </button>
                                {passkeyError ? <InputError className="text-center" message={passkeyError} /> : null}
                                <div className="relative my-3">
                                    <div className="absolute inset-0 flex items-center">
                                        <Separator className="w-full" />
                                    </div>
                                    <div className="relative flex justify-center text-xs uppercase">
                                        <span className="bg-background px-2 text-muted-foreground">{trans('Or use your password')}</span>
                                    </div>
                                </div>
                            </div>
                        ) : null}

                        <Form {...linkPassword.form()} resetOnError>
                            {({ errors, processing }) => (
                                <div className="grid gap-4">
                                    <div className="grid gap-2">
                                        <Label htmlFor="password">{trans('Password')}</Label>
                                        <PasswordInput id="password" name="password" required autoComplete="current-password" autoFocus />
                                        <InputError message={errors.password} />
                                    </div>
                                    <button type="submit" className={appButtonClasses('primary', 'md', 'w-full')} disabled={processing}>
                                        {processing ? <Spinner /> : null}
                                        {trans('Link account')}
                                    </button>
                                </div>
                            )}
                        </Form>

                        <p className="text-center text-[12.5px]/5 text-(--ds-text-muted)">
                            {trans('No password yet?') + ' '}
                            <TextLink href={request()}>{trans('Set one by email')}</TextLink>
                        </p>
                    </>
                ) : (
                    <Form {...linkCode.form()} resetOnError className="grid gap-4" onError={() => setCode('')}>
                        {({ errors, processing }) => (
                            <>
                                {!recovery ? (
                                    <>
                                        <p className="text-center text-[13px]/5 text-(--ds-text)">{trans('Enter the code from your authenticator app.')}</p>
                                        <input type="hidden" name="code" value={code} />
                                        <div className="flex justify-center">
                                            <InputOTP id="otp" value={code} onChange={setCode} maxLength={6} disabled={processing} autoFocus>
                                                <InputOTPGroup>
                                                    {[1, 2, 3, 4, 5, 6].map((index) => (
                                                        <InputOTPSlot key={index} index={index - 1} />
                                                    ))}
                                                </InputOTPGroup>
                                            </InputOTP>
                                        </div>
                                        <InputError className="text-center" message={errors.code} />
                                    </>
                                ) : (
                                    <>
                                        <Input name="recovery_code" type="text" placeholder={trans('Enter recovery code')} required />
                                        <InputError message={errors.recovery_code} />
                                    </>
                                )}
                                <button className={appButtonClasses('primary', 'md', 'w-full')} type="submit" disabled={processing}>
                                    {processing ? <Spinner /> : null}
                                    {trans('Link account')}
                                </button>
                                <button
                                    type="button"
                                    className="text-center text-[12.5px]/5 text-(--ds-text-muted) underline underline-offset-4"
                                    onClick={() => setRecovery(!recovery)}
                                >
                                    {recovery ? trans('Use a code from your app instead') : trans('Use a recovery code instead')}
                                </button>
                            </>
                        )}
                    </Form>
                )}

                <p className="text-center text-[12.5px]/5 text-(--ds-text-muted)">
                    {trans('Not your account?') + ' '}
                    <TextLink href={login()}>{trans('Sign in another way')}</TextLink>
                </p>
            </div>
        </>
    );
}

SsoLink.layout = () => ({
    title: trans('Link your ServerOS account'),
});
