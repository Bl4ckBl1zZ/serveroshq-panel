'use client';

/** resources/js/pages/auth/Register.vue */
import { ArrowLeft } from 'lucide-react';
import { useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import AuthDivider from '@/ui/components/AuthDivider';
import InputError from '@/ui/components/InputError';
import OAuthButtons from '@/ui/components/OAuthButtons';
import PasswordInput from '@/ui/components/PasswordInput';
import PasswordStrength from '@/ui/components/PasswordStrength';
import TextLink from '@/ui/components/TextLink';
import TurnstileWidget from '@/ui/components/TurnstileWidget';
import type { TurnstileWidgetHandle } from '@/ui/components/TurnstileWidget';
import { Checkbox } from '@/ui/components/ui/checkbox';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { Spinner } from '@/ui/components/ui/spinner';
import WorkspaceSlugInput from '@/ui/components/WorkspaceSlugInput';
import { track } from '@/ui/lib/analytics';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Form, Head } from '@/ui/lib/inertia';
import { shake } from '@/ui/lib/shake';
import { cn } from '@/ui/lib/utils';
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

            <div className="mb-6 flex items-center gap-3">
                <div className="flex grow gap-1.5" aria-hidden="true">
                    <span className="h-1 flex-1 rounded-full bg-[#3B7BFF]" />
                    <span className={cn('h-1 flex-1 rounded-full transition-colors duration-500', step === 2 ? 'bg-[#3B7BFF]' : 'bg-(--ds-border-strong)')} />
                </div>
                <span className="shrink-0 text-[12px]/4 font-medium text-(--ds-text-muted)">{' ' + trans('Step :step of 2', { step: String(step ?? '') }) + ' '}</span>
            </div>

            {step === 1 && oauthProviders.length ? (
                <>
                    <OAuthButtons providers={oauthProviders} googleClientId={googleClientId} />
                    <AuthDivider />
                </>
            ) : null}

            <Form
                {...store.form()}
                resetOnSuccess={['password', 'password_confirmation']}
                onError={onError}
                onStart={() => track('signup_submitted')}
                noValidate
                className="flex flex-col gap-6"
            >
                {({ errors, processing }) => (
                    <>
                        <div ref={firstStep} className="grid gap-5" hidden={step !== 1}>
                            <div className="grid gap-2">
                                <Label htmlFor="name">{trans('Name')}</Label>
                                <Input
                                    id="name"
                                    type="text"
                                    required
                                    autoFocus
                                    autoComplete="name"
                                    name="name"
                                    placeholder={trans('Full name')}
                                    aria-invalid={!!(local.name || errors.name)}
                                    onInput={() => clear('name')}
                                    onKeyDown={onEnter}
                                />
                                <InputError message={local.name ?? errors.name} />
                            </div>

                            <div className="grid gap-2">
                                <Label htmlFor="email">{trans('Email address')}</Label>
                                <Input
                                    id="email"
                                    type="email"
                                    required
                                    autoComplete="email"
                                    name="email"
                                    placeholder={trans('email@example.com')}
                                    aria-invalid={!!(local.email || errors.email)}
                                    onInput={() => clear('email')}
                                    onKeyDown={onEnter}
                                />
                                <InputError message={local.email ?? errors.email} />
                            </div>

                            <button type="button" className={appButtonClasses('primary', 'md', 'mt-1 w-full')} onClick={next}>
                                {' ' + trans('Continue') + ' '}
                            </button>
                        </div>

                        <div className="cs-rise grid gap-5" hidden={step !== 2}>
                            <div className="grid gap-2">
                                <Label htmlFor="password">{trans('Password')}</Label>
                                <PasswordInput
                                    id="password"
                                    required
                                    autoComplete="new-password"
                                    name="password"
                                    onInput={onPassword}
                                    placeholder={trans('Password')}
                                    passwordrules={passwordRules}
                                />
                                <InputError message={errors.password} />
                                <PasswordStrength password={password} rules={passwordRules} />
                            </div>

                            <div className="grid gap-2">
                                <Label htmlFor="password_confirmation">{trans('Confirm password')}</Label>
                                <PasswordInput
                                    id="password_confirmation"
                                    required
                                    autoComplete="new-password"
                                    name="password_confirmation"
                                    placeholder={trans('Confirm password')}
                                    passwordrules={passwordRules}
                                />
                                <InputError message={errors.password_confirmation} />
                            </div>

                            <WorkspaceSlugInput domain={workspaceDomain} error={errors.workspace} />

                            {turnstileSiteKey ? (
                                <div className="grid gap-2">
                                    <TurnstileWidget ref={turnstile} siteKey={turnstileSiteKey} />
                                    <InputError message={errors.turnstile} />
                                </div>
                            ) : null}

                            {!selfHosted ? (
                                <Label htmlFor="marketing_emails" className="mt-1 cursor-pointer items-start gap-2.5 text-[12px]/[18px] font-normal text-(--ds-text-muted)">
                                    <Checkbox id="marketing_emails" name="marketing_emails" value="1" className="mt-px" />
                                    <span>{trans('Send me occasional emails about ServerOS updates, new features, community events and exclusive offers.')}</span>
                                </Label>
                            ) : null}

                            <div className="mt-1 flex gap-2">
                                <button
                                    type="button"
                                    className={appButtonClasses('secondary', 'md', 'shrink-0 px-3')}
                                    aria-label={trans('Back to name and email')}
                                    onClick={() => setStep(1)}
                                >
                                    <ArrowLeft className="size-4" strokeWidth={2} />
                                </button>
                                <button className={appButtonClasses('primary', 'md', 'grow')} type="submit" disabled={processing} data-test="register-user-button">
                                    {processing ? <Spinner /> : null}
                                    {trans('Create account') + ' '}
                                </button>
                            </div>
                        </div>

                        <div className="text-center text-[14px]/5 text-(--ds-text-muted)">
                            {' ' + trans('Already have an account?')}{' '}
                            <TextLink href={login()} className="underline underline-offset-4">
                                {trans('Sign in')}
                            </TextLink>
                        </div>
                    </>
                )}
            </Form>
        </>
    );
}

/** Vue set the self-hosted copy with setLayoutProps() during setup; the props callback does it on the server too. */
Register.layout = (props: Props) =>
    props.selfHosted
        ? {
              title: trans('Create your account'),
              description: props.inviteOnly ? trans('This panel is invite only. Use the email your invite went to.') : trans('Your own ServerOS panel. No card, no trial.'),
          }
        : {
              title: trans('Create your account'),
              description: trans('Start with 14 days of Pro, free.'),
          };
