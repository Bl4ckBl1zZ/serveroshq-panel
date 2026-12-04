/** resources/js/components/maintenance/MaintenanceDialog.vue */
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { useForm, usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import maintenanceRoutes from '@/ui/routes/workspace/machines/maintenance';

type Props = {
    machineId: number;
    machineName: string;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

type Action = 'none' | 'reboot' | 'updates';
type Quiet = { startsAt: string; cpu: number; days: number } | null;

const durations = [
    [30, '30 min'],
    [60, '1 h'],
    [120, '2 h'],
    [240, '4 h'],
    [480, '8 h'],
    [1440, '1 day'],
] as const;

function localInput(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');

    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function tomorrowEarly(): string {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    date.setHours(4, 0, 0, 0);

    return localInput(date);
}

function blank() {
    return {
        minutes: 60 as number,
        reason: '',
        public: true,
        starts_at: '',
        action: 'none' as Action,
    };
}

function minStartNow(): string {
    return localInput(new Date(Date.now() + 5 * 60000));
}

export default function MaintenanceDialog({ machineId, machineName, open = false, onOpenChange }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();

    function machineArgs() {
        return { workspace: page.props.workspace.slug, machine: machineId };
    }

    const actions = [
        ['none', trans('Nothing')],
        ['reboot', trans('Restart it')],
        ['updates', trans('Install updates')],
    ] as const;

    const [when, setWhen] = useState<'now' | 'later'>('now');

    const form = useForm(blank());

    const minStart = open && when === 'later' ? minStartNow() : '';

    const [quiet, setQuiet] = useState<Quiet>(null);

    async function loadQuiet(): Promise<void> {
        setQuiet(null);
        try {
            const response = await fetch(onWorkspace(maintenanceRoutes.suggest(machineArgs())).url, { headers: { Accept: 'application/json' } });
            if (response.ok) setQuiet(((await response.json()) as { quiet: Quiet }).quiet);
        } catch {
            setQuiet(null);
        }
    }

    const quietLabel = quiet
        ? new Date(quiet.startsAt).toLocaleString(undefined, {
              weekday: 'long',
              hour: '2-digit',
              minute: '2-digit',
          })
        : null;

    function applyQuiet(): void {
        if (quiet) form.setData('starts_at', localInput(new Date(quiet.startsAt)));
    }

    useWatch(open, (isOpen) => {
        if (isOpen) {
            setWhen('now');
            // form.reset() then form.starts_at = tomorrowEarly(), in one update.
            form.setData({ ...blank(), starts_at: tomorrowEarly() });
            form.clearErrors();
            void loadQuiet();
        }
    });

    // Vue's watch(when): picking "Later" fills in the quietest time if the start is untouched.
    function pickWhen(value: 'now' | 'later'): void {
        if (value === when) return;
        setWhen(value);
        if (value === 'later' && quiet && form.data.starts_at === tomorrowEarly()) applyQuiet();
    }

    let actionHint: string;
    switch (form.data.action) {
        case 'reboot':
            actionHint = trans('ServerOS restarts it when the window starts, and ends maintenance early once it’s back.');
            break;
        case 'updates':
            actionHint = trans('ServerOS installs every waiting update, restarts it if they need that, and ends maintenance early once it’s back.');
            break;
        default:
            actionHint = trans('You do the work. Maintenance ends when the time is up.');
    }

    function submit(): void {
        if (when === 'now') {
            form.transform((data) => ({
                minutes: data.minutes,
                reason: data.reason,
                public: data.public,
            }));
            form.post(onWorkspace(maintenanceRoutes.start(machineArgs())).url, {
                preserveScroll: true,
                onSuccess: () => onOpenChange?.(false),
            });

            return;
        }

        form.transform((data) => ({
            ...data,
            starts_at: data.starts_at ? new Date(data.starts_at).toISOString() : '',
        }));
        form.post(onWorkspace(maintenanceRoutes.schedule(machineArgs())).url, {
            preserveScroll: true,
            onSuccess: () => onOpenChange?.(false),
        });
    }

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-md">
                <form
                    className="flex flex-col"
                    onSubmit={(e) => {
                        e.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex flex-col gap-1 px-5 pt-5">
                        <DialogTitle className="text-base/6 font-semibold">{' ' + trans('Maintenance on :machineName', { machineName })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {' ' +
                                (when === 'now'
                                    ? trans('Reboots and restarts while you work won’t page anyone or set off workflows. Anything still wrong when the time is up is alerted then.')
                                    : trans('Plan it ahead: it shows on the status page from now, and starts on time with alerts held.')) +
                                ' '}
                        </DialogDescription>
                    </div>

                    <div className="flex flex-col gap-5 p-5">
                        <div className="flex flex-col gap-1.5">
                            <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('When')}</span>
                            <div className="ds-segments self-start" role="group" aria-label={trans('When')}>
                                <button type="button" className="cursor-pointer whitespace-nowrap" aria-pressed={when === 'now'} onClick={() => pickWhen('now')}>
                                    {trans('Now')}
                                </button>
                                <button type="button" className="cursor-pointer whitespace-nowrap" aria-pressed={when === 'later'} onClick={() => pickWhen('later')}>
                                    {trans('Later')}
                                </button>
                            </div>
                        </div>

                        {when === 'later' ? (
                            <div className="flex flex-col gap-1.5">
                                <label htmlFor="maintenance-starts" className="text-[13px]/5 font-medium text-(--ds-text-muted)">
                                    {trans('Starts')}
                                </label>
                                <Input id="maintenance-starts" value={form.data.starts_at} onChange={(e) => form.setData('starts_at', e.target.value)} type="datetime-local" min={minStart} required />
                                {quiet && quietLabel ? (
                                    <p className="text-xs/4 text-(--ds-text-muted)">
                                        {trans('Quietest time on :machine: :when, at :cpu% CPU on average over :days days.', {
                                            machine: machineName,
                                            when: quietLabel,
                                            cpu: String(quiet.cpu),
                                            days: String(quiet.days),
                                        }) + ' '}
                                        <button type="button" className="cursor-pointer font-medium text-(--ds-blue) hover:underline hover:underline-offset-4" onClick={applyQuiet}>
                                            {trans('Use it')}
                                        </button>
                                    </p>
                                ) : null}
                                <InputError message={form.errors.starts_at} />
                            </div>
                        ) : null}

                        <div className="flex flex-col gap-1.5">
                            <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('For')}</span>
                            <div className="max-w-full overflow-x-auto">
                                <div className="ds-segments" role="group" aria-label={trans('For how long')}>
                                    {durations.map(([minutes, label]) => (
                                        <button key={minutes} type="button" className="cursor-pointer whitespace-nowrap" aria-pressed={form.data.minutes === minutes} onClick={() => form.setData('minutes', minutes)}>
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <InputError message={form.errors.minutes} />
                        </div>

                        {when === 'later' ? (
                            <div className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('When it starts, ServerOS will')}</span>
                                <div className="max-w-full overflow-x-auto">
                                    <div className="ds-segments" role="group" aria-label={trans('When it starts, ServerOS will')}>
                                        {actions.map(([value, label]) => (
                                            <button key={value} type="button" className="cursor-pointer whitespace-nowrap" aria-pressed={form.data.action === value} onClick={() => form.setData('action', value)}>
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <p className="text-xs/4 text-(--ds-text-muted)">{actionHint}</p>
                                <InputError message={form.errors.action} />
                            </div>
                        ) : null}

                        <label className="flex flex-col gap-1.5">
                            <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('What’s happening')}</span>
                            <Input value={form.data.reason} onChange={(e) => form.setData('reason', e.target.value)} maxLength={200} placeholder={trans('Upgrading Postgres to 17')} />
                            <InputError message={form.errors.reason} />
                        </label>

                        <div className="flex items-center justify-between gap-4">
                            <span className="flex flex-col">
                                <span className="text-[13px]/5 font-medium">{trans('Show on its status page')}</span>
                                <span className="text-xs/4 text-(--ds-text-muted)">
                                    {' ' + (when === 'now' ? trans('Visitors see a maintenance notice instead of an outage.') : trans('Visitors see it coming, then a maintenance notice instead of an outage.')) + ' '}
                                </span>
                            </span>
                            <ToggleSwitch value={form.data.public} onValueChange={(value: boolean) => form.setData('public', value)} label={trans('Show on its status page')} />
                        </div>
                    </div>

                    <div className="flex items-center gap-2 border-t border-(--ds-border) px-4 py-3">
                        <span className="grow" />
                        <AppButton size="sm" variant="quiet" onClick={() => onOpenChange?.(false)}>
                            {trans('Cancel')}
                        </AppButton>
                        <SubmitButton label={when === 'now' ? trans('Start maintenance') : trans('Plan maintenance')} busyLabel={when === 'now' ? 'Starting…' : 'Planning…'} processing={form.processing} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
