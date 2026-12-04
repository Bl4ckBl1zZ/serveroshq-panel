/** resources/js/components/install/MailStep.vue */
import { useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import InputError from '@/ui/components/InputError';
import PasswordInput from '@/ui/components/PasswordInput';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { Form, router } from '@/ui/lib/inertia';
import { postJson } from '@/ui/lib/install';
import type { Check } from '@/ui/lib/install';
import { cn } from '@/ui/lib/utils';
import CheckLines from './CheckLines';
import StepHeading from './StepHeading';
import * as ui from './styles';
import { stepUrl } from './types';
import type { MailProps } from './types';

export default function MailStep({ mail }: { mail: MailProps; docker: boolean }) {
    const inner = useRef<HTMLDivElement>(null);
    const [to, setTo] = useState('');
    const [sending, setSending] = useState(false);
    const [sent, setSent] = useState<Check[] | null>(null);
    const [skipping, setSkipping] = useState(false);

    async function sendTest(): Promise<void> {
        const form = inner.current?.closest('form') ?? undefined;
        setSending(true);
        setSent(null);
        try {
            const result = await postJson<{ ok: boolean; message: string }>('/install/mail/test', {
                ...Object.fromEntries(new FormData(form).entries()),
                to,
            });
            setSent([{ status: result.ok ? 'ok' : 'fail', text: result.message }]);
        } catch (error) {
            setSent([{ status: 'fail', text: errorMessage(error) }]);
        } finally {
            setSending(false);
        }
    }

    function skip(): void {
        router.post(
            '/install/mail/skip',
            {},
            {
                onStart: () => setSkipping(true),
                onFinish: () => setSkipping(false),
            },
        );
    }

    const port = String(mail.port ?? '587');

    return (
        <>
            <StepHeading
                title={trans('Email')}
                description={trans('For invitations, alerts and password resets. You can skip it for now: until it’s set up, emails only go to the panel’s log.')}
            />

            {!mail.editable ? (
                <div className="flex flex-col gap-4">
                    <p className="text-[13px]/5 text-fg-secondary">{trans('Email is set outside the panel (the MAIL_* settings), so it’s changed there.')}</p>
                    <div className="flex gap-2">
                        <DashButton href={stepUrl('address')} className={ui.button} label={trans('Back')} />
                        <DashButton variant="primary" className={cn(ui.button, 'grow')} label={trans('Continue')} loading={skipping} onClick={skip} />
                    </div>
                </div>
            ) : (
                <Form action="/install/mail" method="post" className="flex flex-col gap-4">
                    {({ errors, processing }) => (
                        <>
                            <div ref={inner} className="contents">
                                <div className="grid grid-cols-[1fr_6rem] gap-3">
                                    <div className="flex flex-col gap-2">
                                        <Label htmlFor="host" className={ui.label}>
                                            {trans('SMTP server')}
                                        </Label>
                                        <Input
                                            id="host"
                                            name="host"
                                            required
                                            autoComplete="off"
                                            spellCheck="false"
                                            placeholder="smtp.example.com"
                                            className={ui.field}
                                            defaultValue={mail.host ?? ''}
                                        />
                                    </div>
                                    <div className="flex flex-col gap-2">
                                        <Label htmlFor="port" className={ui.label}>
                                            {trans('Port')}
                                        </Label>
                                        <Input id="port" name="port" required inputMode="numeric" className={ui.field} defaultValue={port} />
                                    </div>
                                </div>
                                <InputError message={errors.host ?? errors.port} />
                                <div className="flex flex-col gap-2">
                                    <Label htmlFor="username" className={ui.label}>
                                        {trans('Username')}
                                    </Label>
                                    <Input id="username" name="username" autoComplete="off" className={ui.field} defaultValue={mail.username ?? ''} />
                                    <InputError message={errors.username} />
                                </div>
                                <div className="flex flex-col gap-2">
                                    <Label htmlFor="mail_password" className={ui.label}>
                                        {trans('Password')}
                                    </Label>
                                    <PasswordInput
                                        id="mail_password"
                                        name="mail_password"
                                        autoComplete="new-password"
                                        className={cn(ui.field, 'pr-10')}
                                        placeholder={mail.hasPassword ? trans('Leave empty to keep the saved one') : ''}
                                    />
                                    <InputError message={errors.mail_password} />
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    <div className="flex flex-col gap-2">
                                        <Label htmlFor="from_address" className={ui.label}>
                                            {trans('From address')}
                                        </Label>
                                        <Input
                                            id="from_address"
                                            name="from_address"
                                            type="email"
                                            required
                                            placeholder="serveros@example.com"
                                            className={ui.field}
                                            defaultValue={mail.fromAddress ?? ''}
                                        />
                                    </div>
                                    <div className="flex flex-col gap-2">
                                        <Label htmlFor="from_name" className={ui.label}>
                                            {trans('From name')}
                                        </Label>
                                        <Input id="from_name" name="from_name" className={ui.field} defaultValue={mail.fromName} />
                                    </div>
                                </div>
                                <InputError message={errors.from_address ?? errors.from_name} />
                            </div>

                            <div className={cn('flex flex-col gap-2', ui.divider)}>
                                <Label htmlFor="to" className={ui.label}>
                                    {trans('Send a test to')}
                                </Label>
                                <div className="flex gap-2">
                                    <Input
                                        id="to"
                                        value={to}
                                        onChange={(e) => setTo(e.target.value)}
                                        type="email"
                                        autoComplete="email"
                                        placeholder="you@example.com"
                                        className={cn(ui.field, 'grow')}
                                    />
                                    <DashButton className={ui.button} label={trans('Send')} loading={sending} disabled={!to} onClick={() => void sendTest()} />
                                </div>
                            </div>
                            {sent ? <CheckLines lines={sent} /> : null}

                            <div className="flex gap-2">
                                <DashButton href={stepUrl('address')} className={ui.button} label={trans('Back')} />
                                <button type="button" className={ui.ghostButton} disabled={skipping || processing} onClick={skip}>
                                    {trans('Skip for now')}
                                </button>
                                <DashButton variant="primary" type="submit" className={cn(ui.button, 'grow')} label={trans('Save')} loading={processing} />
                            </div>
                        </>
                    )}
                </Form>
            )}
        </>
    );
}
