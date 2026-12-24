'use client';

/** resources/js/pages/auth/ResetPassword.vue */
import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import PasswordInput from '@/ui/components/PasswordInput';
import PasswordStrength from '@/ui/components/PasswordStrength';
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
            <Head title={trans('Choose a new password')} />

            <Form
                {...update.form()}
                transform={(data) => ({ ...data, token, email })}
                resetOnSuccess={['password', 'password_confirmation']}
                noValidate
                className="flex flex-col gap-3"
            >
                {({ errors, processing }) => (
                    <>
                        <div>
                            <label htmlFor="email" className="sr-only">
                                {trans('Email address')}
                            </label>
                            <input id="email" type="email" name="email" className="au-field" autoComplete="email" value={email} readOnly aria-invalid={!!errors.email} />
                            {errors.email ? <p className="au-error">{errors.email}</p> : null}
                        </div>

                        <div>
                            <label htmlFor="password" className="sr-only">
                                {trans('Password')}
                            </label>
                            <PasswordInput
                                id="password"
                                name="password"
                                onInput={onPassword}
                                autoComplete="new-password"
                                autoFocus
                                placeholder={trans('Password')}
                                passwordrules={passwordRules}
                                aria-invalid={!!errors.password}
                            />
                            {errors.password ? <p className="au-error">{errors.password}</p> : null}
                            <PasswordStrength className="mt-2" password={password} rules={passwordRules} />
                        </div>

                        <div>
                            <label htmlFor="password_confirmation" className="sr-only">
                                {trans('Confirm password')}
                            </label>
                            <PasswordInput
                                id="password_confirmation"
                                name="password_confirmation"
                                autoComplete="new-password"
                                placeholder={trans('Confirm password')}
                                passwordrules={passwordRules}
                                aria-invalid={!!errors.password_confirmation}
                            />
                            {errors.password_confirmation ? <p className="au-error">{errors.password_confirmation}</p> : null}
                        </div>

                        <button type="submit" className="au-btn au-btn-primary mt-1" disabled={processing} data-test="reset-password-button">
                            {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                            {trans('Save password')}
                        </button>
                    </>
                )}
            </Form>
        </>
    );
}

ResetPassword.layout = () => ({
    title: trans('Choose a new password'),
    description: trans('Once it’s saved, you’ll sign in with it.'),
});
