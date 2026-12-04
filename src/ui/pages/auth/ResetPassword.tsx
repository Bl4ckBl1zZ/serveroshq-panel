'use client';

/** resources/js/pages/auth/ResetPassword.vue */
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import PasswordInput from '@/ui/components/PasswordInput';
import PasswordStrength from '@/ui/components/PasswordStrength';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head } from '@/ui/lib/inertia';
import { update } from '@/ui/routes/password';

type Props = {
    token: string;
    email: string;
    passwordRules: string;
};

export default function ResetPassword({ token, email, passwordRules }: Props) {
    const [password, setPassword] = useState('');

    function onPassword(event: FormEvent<HTMLInputElement>): void {
        setPassword((event.target as HTMLInputElement).value);
    }

    return (
        <>
            <Head title={trans('Reset password')} />

            <Form {...update.form()} transform={(data) => ({ ...data, token, email })} resetOnSuccess={['password', 'password_confirmation']}>
                {({ errors, processing }) => (
                    <div className="grid gap-6">
                        <div className="grid gap-2">
                            <Label htmlFor="email">{trans('Email')}</Label>
                            <Input id="email" type="email" name="email" autoComplete="email" value={email} className="mt-1 block w-full" readOnly />
                            <InputError message={errors.email} className="mt-2" />
                        </div>

                        <div className="grid gap-2">
                            <Label htmlFor="password">{trans('Password')}</Label>
                            <PasswordInput
                                id="password"
                                name="password"
                                onInput={onPassword}
                                autoComplete="new-password"
                                className="mt-1 block w-full"
                                autoFocus
                                placeholder={trans('Password')}
                                passwordrules={passwordRules}
                            />
                            <InputError message={errors.password} />
                            <PasswordStrength password={password} rules={passwordRules} />
                        </div>

                        <div className="grid gap-2">
                            <Label htmlFor="password_confirmation">{' ' + trans('Confirm password') + ' '}</Label>
                            <PasswordInput
                                id="password_confirmation"
                                name="password_confirmation"
                                autoComplete="new-password"
                                className="mt-1 block w-full"
                                placeholder={trans('Confirm password')}
                                passwordrules={passwordRules}
                            />
                            <InputError message={errors.password_confirmation} />
                        </div>

                        <button className={appButtonClasses('primary', 'md', 'mt-4 w-full')} type="submit" disabled={processing} data-test="reset-password-button">
                            {processing ? <Spinner /> : null}
                            {trans('Reset password') + ' '}
                        </button>
                    </div>
                )}
            </Form>
        </>
    );
}

ResetPassword.layout = () => ({
    title: trans('Reset password'),
    description: trans('Please enter your new password below'),
});
