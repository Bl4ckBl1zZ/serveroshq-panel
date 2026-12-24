'use client';

/** resources/js/pages/auth/Register.vue */
import { ArrowLeft, LoaderCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import OAuthButtons from '@/ui/components/OAuthButtons';
import PasswordInput from '@/ui/components/PasswordInput';
import PasswordStrength from '@/ui/components/PasswordStrength';
import TurnstileWidget from '@/ui/components/TurnstileWidget';
import type { TurnstileWidgetHandle } from '@/ui/components/TurnstileWidget';
import WorkspaceSlugInput from '@/ui/components/WorkspaceSlugInput';
import { track } from '@/ui/lib/analytics';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link } from '@/ui/lib/inertia';
import { shake } from '@/ui/lib/shake';
import { login } from '@/ui/routes';
import { store } from '@/ui/routes/register';

type Props = {
    passwordRules: string;
    workspaceDomain: string;
    oauthProviders: string[];
    googleClientId?: string | null;
    turnstileSiteKey: string | null;
    selfHosted?: boolean;
    inviteOnly?: boolean;
};

export default function Register({ passwordRules, workspaceDomain, oauthProviders, googleClientId, turnstileSiteKey, selfHosted }: Props) {
    const [step, setStep] = useState<1 | 2>(1);
    const firstStep = useRef<HTMLDivElement>(null);
    const [local, setLocal] = useState<{ name?: string; email?: string }>({});
    const turnstile = useRef<TurnstileWidgetHandle>(null);
    const [password, setPassword] = useState('');

    function next(): void {
        const name = firstStep.current?.querySelector<HTMLInputElement>('#name');
        const email = firstStep.current?.querySelector<HTMLInputElement>('#email');
        const errors: { name?: string; email?: string } = {};

        if (!name?.value.trim()) errors.name = trans('Tell us your name.');
        if (!email?.value.trim()) errors.email = trans('We need your email address.');
        else if (!email.validity.valid) errors.email = trans('That doesn’t look like an email address.');

        setLocal(errors);
        const first = errors.name ? name : errors.email ? email : null;
        if (first) {
            shake(first);
            return;
        }
        setStep(2);
        track('signup_step_completed', { step: 1 });
    }

    function clear(field: 'name' | 'email'): void {
        if (local[field]) setLocal({ ...local, [field]: undefined });
    }

    function onEnter(event: KeyboardEvent<HTMLInputElement>): void {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        next();
    }

    function onError(errors: Record<string, string>): void {
        track('signup_failed', { fields: Object.keys(errors) });
        if (errors.name || errors.email) setStep(1);
        turnstile.current?.reset();
    }

    function onPassword(event: FormEvent<HTMLInputElement>): void {
        setPassword((event.target as HTMLInputElement).value);
    }

    return (
        <>
            <Head title={trans('Create account')} />

            <Form
                {...store.form()}
                resetOnSuccess={['password', 'password_confirmation']}
                onError={onError}
                onStart={() => track('signup_submitted')}
                noValidate
            >
                {({ errors, processing }) => (
                    <>
                        <div ref={firstStep} className="flex flex-col gap-3" hidden={step !== 1}>
                            <div>
                                <label htmlFor="name" className="sr-only">
                                    {trans('Your name')}
                                </label>
                                <input
                                    id="name"
                                    type="text"
                                    name="name"
                                    className="au-field"
                                    required
                                    autoComplete="name"
                                    placeholder={trans('Your name')}
                                    aria-invalid={!!(local.name || errors.name)}
                                    onInput={() => clear('name')}
                                    onKeyDown={onEnter}
                                />
                                {(local.name ?? errors.name) ? <p className="au-error">{local.name ?? errors.name}</p> : null}
                            </div>

                            <div>
                                <label htmlFor="email" className="sr-only">
                                    {trans('Email address')}
                                </label>
                                <input
                                    id="email"
                                    type="email"
                                    name="email"
                                    className="au-field"
                                    required
                                    autoComplete="email"
                                    autoCapitalize="off"
                                    spellCheck="false"
                                    placeholder={trans('you@company.com')}
                                    aria-invalid={!!(local.email || errors.email)}
                                    onInput={() => clear('email')}
                                    onKeyDown={onEnter}
                                />
                                {(local.email ?? errors.email) ? <p className="au-error">{local.email ?? errors.email}</p> : null}
                            </div>

                            <button type="button" className="au-btn au-btn-primary" onClick={next}>
                                {trans('Continue with email')}
                            </button>
                        </div>

                        <div className="cs-rise flex flex-col gap-3" hidden={step !== 2}>
                            <div>
                                <label htmlFor="password" className="sr-only">
                                    {trans('Password')}
                                </label>
                                <PasswordInput
                                    id="password"
                                    required
                                    autoComplete="new-password"
                                    name="password"
                                    onInput={onPassword}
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
                                    required
                                    autoComplete="new-password"
                                    name="password_confirmation"
                                    placeholder={trans('Confirm password')}
                                    passwordrules={passwordRules}
                                    aria-invalid={!!errors.password_confirmation}
                                />
                                {errors.password_confirmation ? <p className="au-error">{errors.password_confirmation}</p> : null}
                            </div>

                            <WorkspaceSlugInput className="mt-2" domain={workspaceDomain} error={errors.workspace} />

                            {turnstileSiteKey ? (
                                <div>
                                    <TurnstileWidget ref={turnstile} siteKey={turnstileSiteKey} />
                                    {errors.turnstile ? <p className="au-error">{errors.turnstile}</p> : null}
                                </div>
                            ) : null}

                            {!selfHosted ? (
                                <label className="au-check mt-1">
                                    <input type="checkbox" name="marketing_emails" value="1" />
                                    <span>{trans('Send me occasional emails about ServerOS updates, new features, community events and exclusive offers.')}</span>
                                </label>
                            ) : null}

                            <button type="submit" className="au-btn au-btn-primary mt-1" disabled={processing} data-test="register-user-button">
                                {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                                {trans('Create account')}
                            </button>
                            <p className="text-center">
                                <button type="button" className="au-quiet inline-flex items-center gap-1.5" onClick={() => setStep(1)}>
                                    <ArrowLeft className="size-3.5" />
                                    {trans('Back to name and email')}
                                </button>
                            </p>
                        </div>
                    </>
                )}
            </Form>

            {step === 1 && oauthProviders.length ? (
                <>
                    <p className="au-or">{trans('or')}</p>
                    <OAuthButtons providers={oauthProviders} googleClientId={googleClientId} />
                </>
            ) : null}

            <p className="au-foot">
                {trans('Already have an account?') + ' '}
                <Link href={login.url()} className="au-link">
                    {trans('Sign in')}
                </Link>
            </p>
        </>
    );
}

/** Vue set the self-hosted copy with setLayoutProps() during setup; the props callback does it on the server too. */
Register.layout = (props: Props) =>
    props.selfHosted
        ? {
              title: trans('Create your account'),
              description: props.inviteOnly ? trans('This panel is invite only. Use the email your invite went to.') : trans('Your own ServerOS panel. No card, no trial.'),
              terms: true,
          }
        : {
              title: trans('Create your account'),
              description: trans('Run every server from one place.'),
              terms: true,
          };
