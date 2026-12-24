'use client';

/** resources/js/pages/auth/TwoFactorChallenge.vue */
import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link, setLayoutProps } from '@/ui/lib/inertia';
import { login } from '@/ui/routes';
import { store } from '@/ui/routes/two-factor/login';

// The code step of signing in, worded as serveros.com's own sign-in words it.
function heading(useRecovery: boolean): { title: string; description: string } {
    return useRecovery
        ? {
              title: trans('Use a recovery code'),
              description: trans('Enter one of the recovery codes you saved when you turned on two-factor authentication.'),
          }
        : {
              title: trans('Enter your code'),
              description: trans('Open your authenticator app and enter the 6-digit code for ServerOS.'),
          };
}

export default function TwoFactorChallenge() {
    const [recovery, setRecovery] = useState(false);
    const [code, setCode] = useState('');
    const field = useRef<HTMLInputElement>(null);

    const { title, description } = heading(recovery);
    useEffect(() => {
        setLayoutProps({ title, description });
    }, [title, description]);

    function toggle(clearErrors: () => void): void {
        flushSync(() => {
            setRecovery(!recovery);
            setCode('');
            clearErrors();
        });
        field.current?.focus();
    }

    return (
        <>
            <Head title={trans('Two-factor authentication')} />

            <Form {...store.form()} resetOnError noValidate onError={() => setCode('')}>
                {({ errors, processing, clearErrors }) => (
                    <>
                        {!recovery ? (
                            <div key="code">
                                <label htmlFor="code" className="sr-only">
                                    {trans('Authentication code')}
                                </label>
                                {/* A pasted or autofilled code is cut down to its six digits. (No maxLength: it would
                                    cut "123 456" to "123 45" before the space is taken out.) */}
                                <input
                                    id="code"
                                    ref={field}
                                    name="code"
                                    className="au-field au-code"
                                    value={code}
                                    placeholder={trans('6-digit code')}
                                    inputMode="numeric"
                                    autoComplete="one-time-code"
                                    pattern="[0-9]*"
                                    autoFocus
                                    aria-invalid={!!errors.code}
                                    aria-describedby="code-error"
                                    onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                                />
                                {errors.code ? (
                                    <p id="code-error" className="au-error">
                                        {errors.code}
                                    </p>
                                ) : null}
                            </div>
                        ) : (
                            <div key="recovery">
                                <label htmlFor="recovery_code" className="sr-only">
                                    {trans('Recovery code')}
                                </label>
                                <input
                                    id="recovery_code"
                                    ref={field}
                                    name="recovery_code"
                                    className="au-field font-mono placeholder:font-sans"
                                    placeholder={trans('Recovery code')}
                                    autoComplete="off"
                                    autoCapitalize="off"
                                    spellCheck="false"
                                    aria-invalid={!!errors.recovery_code}
                                    aria-describedby="recovery-code-error"
                                />
                                {errors.recovery_code ? (
                                    <p id="recovery-code-error" className="au-error">
                                        {errors.recovery_code}
                                    </p>
                                ) : null}
                            </div>
                        )}

                        <button type="submit" className="au-btn au-btn-primary mt-3" disabled={processing}>
                            {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                            {trans('Verify')}
                        </button>

                        <p className="au-foot">
                            <button type="button" className="au-link" onClick={() => toggle(clearErrors)}>
                                {recovery ? trans('Use your authenticator app instead') : trans('Use a recovery code instead')}
                            </button>
                        </p>
                    </>
                )}
            </Form>

            <p className="mt-3 text-center">
                <Link href={login.url()} className="au-quiet">
                    {trans('Back to sign in')}
                </Link>
            </p>
        </>
    );
}

/** The first title and description, so the server render has them (Vue set them during setup). */
TwoFactorChallenge.layout = () => heading(false);
