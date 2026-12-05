'use client';

/** resources/js/pages/auth/ConfirmPassword.vue */
import { useEffect, useRef } from 'react';
import InputError from '@/ui/components/InputError';
import PasskeyVerify from '@/ui/components/PasskeyVerify';
import PasswordInput from '@/ui/components/PasswordInput';
import { Label } from '@/ui/components/ui/label';
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
// Laravel\Passkeys PasskeyConfirmationController index / store.
import { confirmOptions, confirm as confirmStore } from '@/ui/routes/passkey';
import { store } from '@/ui/routes/password/confirm';

export default function ConfirmPassword() {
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
            <Head title={trans('Confirm password')} />

            <PasskeyVerify
                routes={{
                    options: confirmOptions(),
                    submit: confirmStore(),
                }}
                label={trans('Confirm with passkey')}
                loadingLabel={trans('Confirming...')}
                separator={trans('Or confirm with password')}
            />

            <Form {...store.form()} resetOnSuccess>
                {({ errors, processing }) => (
                    <div className="space-y-6">
                        <div className="grid gap-2">
                            <Label htmlFor="password">{trans('Password')}</Label>
                            <PasswordInput id="password" name="password" className="mt-1 block w-full" required autoComplete="current-password" autoFocus />

                            <InputError message={errors.password} />
                        </div>

                        <div className="flex items-center">
                            <button className={appButtonClasses('primary', 'md', 'w-full')} disabled={processing} data-test="confirm-password-button">
                                {processing ? <Spinner /> : null}
                                {trans('Confirm password') + ' '}
                            </button>
                        </div>
                    </div>
                )}
            </Form>
        </>
    );
}

ConfirmPassword.layout = () => ({
    title: trans('Confirm password'),
    description: trans('This is a secure area of the application. Please confirm your password before continuing.'),
});
