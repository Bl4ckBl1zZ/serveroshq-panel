/** resources/js/components/monitors/AlertsDialog.vue */
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { useForm } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type Alerts = {
    email: boolean;
    webhook: string | null;
    muted?: string[];
    telegram?: { chat: string | null; set: boolean };
};

type Channel = 'webhook' | 'telegram';

type AlertsForm = {
    email: boolean;
    webhook: string;
    telegram_chat: string;
    telegram_token: string;
    muted: string[];
};

function kinds() {
    return [
        {
            key: 'machines',
            label: trans('A machine stops reporting'),
            hint: trans('And when it’s back.'),
        },
        {
            key: 'resources',
            label: trans('High CPU, memory or disk usage'),
            hint: null,
        },
        {
            key: 'services',
            label: trans('A service stops or keeps restarting'),
            hint: trans('Not when you stop it, or a deploy or Swarm replaces it.'),
        },
        { key: 'deploys', label: trans('A deploy fails'), hint: null },
        { key: 'backups', label: trans('A backup fails'), hint: null },
        {
            key: 'monitors',
            label: trans('A monitor goes down'),
            hint: trans('And two weeks before a certificate expires.'),
        },
        { key: 'workflows', label: trans('A workflow fails'), hint: null },
        {
            key: 'updates',
            label: trans('A daemon update waits for approval'),
            hint: trans('And when one is installed, on machines that ask first.'),
        },
        {
            key: 'security',
            label: trans('A waiting update fixes a known vulnerability'),
            hint: trans('High and critical CVEs, at most once a day. Straight away for any being used in attacks.'),
        },
    ];
}

/** v-model:open → open / onOpenChange. */
export default function AlertsDialog({ alerts, open = false, onOpenChange }: { alerts: Alerts; open?: boolean; onOpenChange?: (open: boolean) => void }) {
    const form = useForm<AlertsForm>({
        email: true,
        webhook: '',
        telegram_chat: '',
        telegram_token: '',
        muted: [],
    });

    function sends(kind: string): boolean {
        return !form.data.muted.includes(kind);
    }

    function setSends(kind: string, on: boolean): void {
        form.setData('muted', on ? form.data.muted.filter((k) => k !== kind) : [...form.data.muted, kind]);
    }

    const [test, setTest] = useState<{ ok: boolean; message: string; channel: Channel } | null>(null);
    const [testing, setTesting] = useState<Channel | null>(null);
    const telegramSaved = alerts.telegram?.set ?? false;

    useWatch(open, (isOpen) => {
        if (!isOpen) return;
        // form.defaults({...}) then form.reset(), in one update.
        const values: AlertsForm = {
            email: alerts.email,
            webhook: alerts.webhook ?? '',
            telegram_chat: alerts.telegram?.chat ?? '',
            telegram_token: '',
            muted: [...(alerts.muted ?? [])],
        };
        form.setDefaults(values);
        form.setData(values);
        form.clearErrors();
        setTest(null);
    });

    async function sendTest(channel: Channel): Promise<void> {
        setTesting(channel);
        setTest(null);
        const body =
            channel === 'telegram'
                ? {
                      channel,
                      telegram_chat: form.data.telegram_chat,
                      telegram_token: form.data.telegram_token || null,
                  }
                : { channel, webhook: form.data.webhook };

        try {
            const response = await fetch(workspacePath('/monitor-alerts/test'), {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
                },
                body: JSON.stringify(body),
            });
            const answer = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };

            setTest(
                response.ok
                    ? answer.ok
                        ? {
                              ok: true,
                              message: trans('Sent. Check the channel.'),
                              channel,
                          }
                        : { ok: false, message: answer.error || trans("That didn't send."), channel }
                    : {
                          ok: false,
                          message: describe(response.status, answer),
                          channel,
                      },
            );
        } catch (cause) {
            setTest({ ok: false, message: errorMessage(cause), channel });
        } finally {
            setTesting(null);
        }
    }

    function submit(event: FormEvent): void {
        event.preventDefault();
        form.put(workspacePath('/monitor-alerts'), {
            preserveScroll: true,
            onSuccess: () => onOpenChange?.(false),
        });
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-md">
                <form className="flex flex-col" onSubmit={submit}>
                    <div className="flex flex-col gap-1 px-5 pt-5">
                        <DialogTitle className="text-base/6 font-semibold">{' ' + trans('Alerts') + ' '}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('Where alerts go, and which ones are worth hearing about.') + ' '}</DialogDescription>
                    </div>

                    <div className="flex max-h-[min(70dvh,40rem)] flex-col gap-5 overflow-y-auto p-5">
                        <div className="flex items-center justify-between gap-4">
                            <span className="flex flex-col">
                                <span className="text-[13px]/5 font-medium">{trans('Email')}</span>
                                <span className="text-xs/4 text-(--ds-text-muted)">{' ' + trans('To the workspace’s owners and admins.') + ' '}</span>
                            </span>
                            <ToggleSwitch value={form.data.email} onValueChange={(on) => form.setData('email', on)} label={trans('Email alerts')} />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="alerts-webhook" className="text-[13px]/5 font-medium">
                                {' ' + trans('Webhook') + ' '}
                            </label>
                            <div className="flex gap-2">
                                <Input
                                    id="alerts-webhook"
                                    value={form.data.webhook}
                                    onChange={(e) => {
                                        form.setData('webhook', e.target.value);
                                        setTest(null);
                                    }}
                                    type="url"
                                    placeholder={trans('https://hooks.slack.com/services/…')}
                                    autoComplete="off"
                                    spellCheck="false"
                                    className="min-w-0 grow font-ui-mono text-[13px]"
                                />
                                <AppButton disabled={!form.data.webhook || testing !== null} onClick={() => void sendTest('webhook')}>
                                    {testing === 'webhook' ? trans('Sending…') : trans('Send test')}
                                </AppButton>
                            </div>
                            <span className="text-xs/4 text-(--ds-text-muted)">{' ' + trans('A Slack or Discord incoming webhook, or any https address that takes a JSON POST.') + ' '}</span>
                            {test?.channel === 'webhook' ? (
                                <p className={cn('text-xs/4', test.ok ? 'text-(--ds-green)' : 'text-(--ds-red)')} role="status">
                                    {test.message}
                                </p>
                            ) : null}
                            <InputError message={form.errors.webhook} />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="alerts-telegram-chat" className="text-[13px]/5 font-medium">
                                {' ' + trans('Telegram') + ' '}
                            </label>
                            <div className="flex gap-2">
                                <Input
                                    id="alerts-telegram-chat"
                                    value={form.data.telegram_chat}
                                    onChange={(e) => {
                                        form.setData('telegram_chat', e.target.value);
                                        setTest(null);
                                    }}
                                    placeholder={trans('Chat id, like -1001234567890')}
                                    aria-label={trans('Telegram chat id')}
                                    autoComplete="off"
                                    spellCheck="false"
                                    className="min-w-0 grow font-ui-mono text-[13px]"
                                />
                                <AppButton disabled={!form.data.telegram_chat || (!form.data.telegram_token && !telegramSaved) || testing !== null} onClick={() => void sendTest('telegram')}>
                                    {testing === 'telegram' ? trans('Sending…') : trans('Send test')}
                                </AppButton>
                            </div>
                            {form.data.telegram_chat ? (
                                <Input
                                    value={form.data.telegram_token}
                                    onChange={(e) => {
                                        form.setData('telegram_token', e.target.value);
                                        setTest(null);
                                    }}
                                    type="password"
                                    placeholder={telegramSaved ? trans('Bot token saved. Paste a new one to change it.') : trans('Bot token from @BotFather')}
                                    aria-label={trans('Telegram bot token')}
                                    autoComplete="off"
                                    spellCheck="false"
                                    className="font-ui-mono text-[13px]"
                                />
                            ) : null}
                            <span className="text-xs/4 text-(--ds-text-muted)">
                                {' ' + trans('Make a bot with @BotFather and add it to the chat. Leave the chat id empty to stop sending to Telegram.') + ' '}
                            </span>
                            {test?.channel === 'telegram' ? (
                                <p className={cn('text-xs/4', test.ok ? 'text-(--ds-green)' : 'text-(--ds-red)')} role="status">
                                    {test.message}
                                </p>
                            ) : null}
                            <InputError message={form.errors.telegram_chat} />
                            <InputError message={form.errors.telegram_token} />
                        </div>

                        <fieldset className="flex flex-col">
                            <legend className="mb-1 text-[13px]/5 font-medium">{' ' + trans('What to send') + ' '}</legend>
                            {kinds().map((kind) => (
                                <div key={kind.key} className="flex items-center justify-between gap-4 border-b border-(--ds-divider) py-2.5 last:border-b-0">
                                    <span className="flex flex-col">
                                        <span className="text-[13px]/5">{kind.label}</span>
                                        {kind.hint ? <span className="text-xs/4 text-(--ds-text-muted)">{kind.hint}</span> : null}
                                    </span>
                                    <ToggleSwitch value={sends(kind.key)} label={kind.label} onValueChange={(on) => setSends(kind.key, on)} />
                                </div>
                            ))}
                            <InputError message={form.errors.muted} />
                        </fieldset>
                    </div>

                    <div className="flex items-center gap-2 border-t border-(--ds-border) px-4 py-3">
                        <span className="grow" />
                        <AppButton size="sm" variant="quiet" onClick={() => onOpenChange?.(false)}>
                            {' ' + trans('Cancel') + ' '}
                        </AppButton>
                        <SubmitButton label={trans('Save')} busyLabel="Saving…" processing={form.processing} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
