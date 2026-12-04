'use client';

/** resources/js/pages/auth/TwoFactorChallenge.vue */
import { useEffect, useState } from 'react';
import InputError from '@/ui/components/InputError';
import { Input } from '@/ui/components/ui/input';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, setLayoutProps } from '@/ui/lib/inertia';
import { store } from '@/ui/routes/two-factor/login';
import type { TwoFactorConfigContent } from '@/ui/types';

function configContent(showRecoveryInput: boolean): TwoFactorConfigContent {
    if (showRecoveryInput) {
        return {
            title: trans('Recovery code'),
            description: trans('Please confirm access to your account by entering one of your emergency recovery codes.'),
            buttonText: trans('login using an authentication code'),
        };
    }

    return {
        title: trans('Authentication code'),
        description: trans('Enter the authentication code provided by your authenticator application.'),
        buttonText: trans('login using a recovery code'),
    };
}

const linkButton =
    'text-foreground underline decoration-neutral-300 underline-offset-4 transition-colors duration-300 ease-out hover:decoration-current! dark:decoration-neutral-500';

export default function TwoFactorChallenge() {
    const [showRecoveryInput, setShowRecoveryInput] = useState(false);
    const [code, setCode] = useState('');

    const authConfigContent = configContent(showRecoveryInput);

    useEffect(() => {
        setLayoutProps({
            title: authConfigContent.title,
            description: authConfigContent.description,
        });
    }, [authConfigContent.title, authConfigContent.description]);

    const toggleRecoveryMode = (clearErrors: () => void): void => {
        setShowRecoveryInput(!showRecoveryInput);
        clearErrors();
        setCode('');
    };

    return (
        <>
            <Head title={trans('Two-factor authentication')} />

            <div className="space-y-6">
                {!showRecoveryInput ? (
                    <Form key="code" {...store.form()} className="space-y-4" resetOnError onError={() => setCode('')}>
                        {({ errors, processing, clearErrors }) => (
                            <>
                                <input type="hidden" name="code" value={code} />
                                <div className="flex flex-col items-center justify-center space-y-3 text-center">
                                    <div className="flex w-full items-center justify-center">
                                        <InputOTP id="otp" value={code} onChange={setCode} maxLength={6} disabled={processing} autoFocus>
                                            <InputOTPGroup>
                                                {[1, 2, 3, 4, 5, 6].map((index) => (
                                                    <InputOTPSlot key={index} index={index - 1} />
                                                ))}
                                            </InputOTPGroup>
                                        </InputOTP>
                                    </div>
                                    <InputError message={errors.code} />
                                </div>
                                <button className={appButtonClasses('primary', 'md', 'w-full')} type="submit" disabled={processing}>
                                    {' ' + trans('Continue') + ' '}
                                </button>
                                <div className="text-center text-sm text-muted-foreground">
                                    <span>{trans('or you can') + ' '} </span>
                                    <button type="button" className={linkButton} onClick={() => toggleRecoveryMode(clearErrors)}>
                                        {authConfigContent.buttonText}
                                    </button>
                                </div>
                            </>
                        )}
                    </Form>
                ) : (
                    <Form key="recovery" {...store.form()} className="space-y-4" resetOnError>
                        {({ errors, processing, clearErrors }) => (
                            <>
                                <Input name="recovery_code" type="text" placeholder={trans('Enter recovery code')} autoFocus required />
                                <InputError message={errors.recovery_code} />
                                <button className={appButtonClasses('primary', 'md', 'w-full')} type="submit" disabled={processing}>
                                    {' ' + trans('Continue') + ' '}
                                </button>

                                <div className="text-center text-sm text-muted-foreground">
                                    <span>{trans('or you can') + ' '} </span>
                                    <button type="button" className={linkButton} onClick={() => toggleRecoveryMode(clearErrors)}>
                                        {authConfigContent.buttonText}
                                    </button>
                                </div>
                            </>
                        )}
                    </Form>
                )}
            </div>
        </>
    );
}

/** The first title and description, so the server render has them (Vue set them during setup). */
TwoFactorChallenge.layout = () => {
    const content = configContent(false);
    return { title: content.title, description: content.description };
};
