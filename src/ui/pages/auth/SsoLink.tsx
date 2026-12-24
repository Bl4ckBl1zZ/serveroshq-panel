'use client';

/** resources/js/pages/auth/SsoLink.vue */
import { usePasskeyVerify } from '@laravel/passkeys/react';
import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import PasswordInput from '@/ui/components/PasswordInput';
import { Input } from '@/ui/components/ui/input';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import { Label } from '@/ui/components/ui/label';
import { Spinner } from '@/ui/components/ui/spinner';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link } from '@/ui/lib/inertia';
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

export default function SsoLink({ stage }: Props) {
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

            <div className="flex flex-col gap-6">
                {stage === 'password' ? (
                    <>
                        {passkeySupported ? (
                            <div className="grid gap-2">
                                <button type="button" className="au-btn au-btn-secondary" disabled={passkeyLoading} onClick={() => void verify()}>
                                    {passkeyLoading ? <Spinner /> : <KeyRound className="h-4 w-4" />}
                                    {trans('Use a passkey')}
                                </button>
                                {passkeyError ? <InputError className="text-center" message={passkeyError} /> : null}
                                <p className="au-or mb-1!">{trans('or')}</p>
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
                                    <button type="submit" className="au-btn au-btn-primary" disabled={processing}>
                                        {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                                        {trans('Link account')}
                                    </button>
                                </div>
                            )}
                        </Form>

                        <p className="text-center text-[14px]/5 text-(--ds-text-muted)">
                            {trans('No password yet?') + ' '}
                            <Link href={request.url()} className="au-link">
                                {trans('Set one by email')}
                            </Link>
                        </p>
                    </>
                ) : (
                    <Form {...linkCode.form()} resetOnError className="grid gap-4" onError={() => setCode('')}>
                        {({ errors, processing }) => (
                            <>
                                {!recovery ? (
                                    <>
                                        <p className="text-center text-[14px]/5 text-(--ds-text)">{trans('Enter the code from your authenticator app.')}</p>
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
                                <button className="au-btn au-btn-primary" type="submit" disabled={processing}>
                                    {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                                    {trans('Link account')}
                                </button>
                                <button
                                    type="button"
                                    className="cursor-pointer text-center text-[14px]/5 text-(--ds-text-muted) underline underline-offset-4"
                                    onClick={() => setRecovery(!recovery)}
                                >
                                    {recovery ? trans('Use a code from your app instead') : trans('Use a recovery code instead')}
                                </button>
                            </>
                        )}
                    </Form>
                )}

                <p className="text-center text-[14px]/5 text-(--ds-text-muted)">
                    {trans('Not your account?') + ' '}
                    <Link href={login.url()} className="au-link">
                        {trans('Sign in another way')}
                    </Link>
                </p>
            </div>
        </>
    );
}

SsoLink.layout = ({ email, workspace, connection }: Props) => ({
    title: trans('Link your ServerOS account'),
    description: trans(':email already has a ServerOS account. Sign in to it once to link it to :connection at :workspace. After that, SSO signs you straight in.', {
        email,
        connection,
        workspace,
    }),
});
