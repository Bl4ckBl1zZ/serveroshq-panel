/** resources/js/components/monitors/MonitorDialog.vue */
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import { every, intervals } from '@/ui/components/monitors/monitors';
import type { MachineOption, Monitor } from '@/ui/components/monitors/monitors';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuOption } from '@/ui/components/ui/select';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { useSelfHosted } from '@/ui/composables/useSelfHosted';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { useForm } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type FormData = {
    name: string;
    type: 'http' | 'tcp';
    url: string;
    host: string;
    port: number | string | undefined;
    interval: number;
    timeout: number;
    expected_status: number | string | undefined;
    keyword: string;
    machine_id: number | null;
    alerts: boolean;
};

const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';
const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

/** Vue's v-model.number: a number when it parses, else the raw text. */
function toNumber(value: string): number | string {
    const n = parseFloat(value);

    return Number.isNaN(n) ? value : n;
}

function suggestedName(data: FormData): string {
    if (data.type === 'tcp') {
        return data.host && data.port ? `${data.host}:${data.port}` : '';
    }
    try {
        return new URL(data.url).hostname.replace(/^www\./, '');
    } catch {
        return '';
    }
}

export default function MonitorDialog({
    monitor,
    machines,
    minInterval,
    open = false,
    onOpenChange,
}: {
    monitor?: Monitor | null;
    machines: MachineOption[];
    minInterval: number;
    open?: boolean;
    onOpenChange?: (value: boolean) => void;
}) {
    const selfHosted = useSelfHosted();

    const form = useForm<FormData>({
        name: '',
        type: 'http',
        url: '',
        host: '',
        port: undefined,
        interval: 60,
        timeout: 10,
        expected_status: undefined,
        keyword: '',
        machine_id: null,
        alerts: true,
    });

    const [more, setMore] = useState(false);
    const [nameTouched, setNameTouched] = useState(false);

    useWatch(open, (isOpen) => {
        if (!isOpen) return;

        const m = monitor;
        const values: FormData = {
            name: m?.name ?? '',
            type: m?.type ?? 'http',
            url: m?.url ?? '',
            host: m?.host ?? '',
            port: m?.port ?? undefined,
            interval: m?.interval ?? Math.max(60, minInterval),
            timeout: m?.timeout ?? 10,
            expected_status: m?.expectedStatus ?? undefined,
            keyword: m?.keyword ?? '',
            machine_id: m?.machineId ?? null,
            alerts: m?.alerts ?? true,
        };
        form.clearErrors();
        form.setDefaults(values);
        form.setData(values);
        setNameTouched(!!m);
        setMore(!!(m && (m.expectedStatus || m.keyword || m.machineId)));
    });

    /** Sets fields; the URL, host, port and type also suggest a name (Vue's watch). */
    function update(patch: Partial<FormData>): void {
        const next = { ...form.data, ...patch };
        if (!nameTouched && ('url' in patch || 'host' in patch || 'port' in patch || 'type' in patch)) {
            next.name = suggestedName(next);
        }
        form.setData(next);
    }

    const expectExact = form.data.expected_status !== undefined;

    function chooseMachine(id: number | null): void {
        const machine = machines.find((m) => m.id === id);
        if (machine) {
            const patch: Partial<FormData> = { machine_id: machine.id };
            if (form.data.type === 'tcp' && machine.ip && !form.data.host) patch.host = machine.ip;
            update(patch);
        } else {
            form.setData('machine_id', null);
        }
    }

    const machineOptions: SelectMenuOption<number | null>[] = [{ value: null, label: trans('No machine') }, ...machines.map((machine) => ({ value: machine.id, label: machine.name }))];

    function submit(): void {
        const options = {
            preserveScroll: true,
            onSuccess: () => onOpenChange?.(false),
        };

        if (monitor) {
            form.put(workspacePath(`/monitors/${monitor.id}`), options);
        } else {
            form.post(workspacePath('/monitors'), options);
        }
    }

    const errors = form.errors as Partial<Record<keyof FormData, string>>;

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal max-h-[90dvh] gap-0 overflow-y-auto p-0 font-ui text-foreground sm:max-w-lg">
                <form
                    className="flex flex-col"
                    onSubmit={(e) => {
                        e.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex flex-col gap-1 px-5 pt-5">
                        <DialogTitle className="text-base/6 font-semibold">{monitor ? trans('Edit monitor') : trans('New monitor')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {' ' + trans('Checked from ServerOS, outside your machines, so it sees what your visitors see.') + ' '}
                        </DialogDescription>
                    </div>

                    <div className="flex flex-col gap-4 p-5">
                        <div className="ds-segments self-start" role="group" aria-label={trans('What to check')}>
                            <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={form.data.type === 'http'} onClick={() => update({ type: 'http' })}>
                                {' ' + trans('Website or API') + ' '}
                            </button>
                            <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={form.data.type === 'tcp'} onClick={() => update({ type: 'tcp' })}>
                                {' ' + trans('Port') + ' '}
                            </button>
                        </div>

                        {form.data.type === 'http' ? (
                            <div className="flex flex-col gap-1.5">
                                <label htmlFor="monitor-url" className={labelClass}>
                                    {trans('URL')}
                                </label>
                                <Input
                                    id="monitor-url"
                                    value={form.data.url}
                                    onChange={(e) => update({ url: e.target.value })}
                                    type="url"
                                    inputMode="url"
                                    placeholder={trans('https://shop.example.com/health')}
                                    autoComplete="off"
                                    spellCheck="false"
                                    className="font-ui-mono text-[13px]"
                                    required
                                />
                                <InputError message={errors.url} />
                            </div>
                        ) : (
                            <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="monitor-host" className={labelClass}>
                                        {' ' + trans('Host') + ' '}
                                    </label>
                                    <Input
                                        id="monitor-host"
                                        value={form.data.host}
                                        onChange={(e) => update({ host: e.target.value })}
                                        placeholder={trans('db.example.com')}
                                        autoComplete="off"
                                        spellCheck="false"
                                        className="font-ui-mono text-[13px]"
                                        required
                                    />
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="monitor-port" className={labelClass}>
                                        {' ' + trans('Port') + ' '}
                                    </label>
                                    <Input
                                        id="monitor-port"
                                        value={form.data.port ?? ''}
                                        onChange={(e) => update({ port: toNumber(e.target.value) })}
                                        type="number"
                                        min="1"
                                        max="65535"
                                        placeholder="5432"
                                        className="font-ui-mono text-[13px]"
                                        required
                                    />
                                </div>
                                <InputError className="col-span-2" message={errors.host ?? errors.port} />
                            </div>
                        )}

                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="monitor-name" className={labelClass}>
                                {' ' + trans('Name') + ' '}
                            </label>
                            <Input
                                id="monitor-name"
                                value={form.data.name}
                                onChange={(e) => {
                                    form.setData('name', e.target.value);
                                    setNameTouched(true);
                                }}
                                maxLength={80}
                                placeholder={trans('Shop')}
                                autoComplete="off"
                                required
                            />
                            <InputError message={errors.name} />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <span className={labelClass}>{trans('Check every')}</span>
                            <div className="max-w-full overflow-x-auto">
                                <div className="ds-segments" role="group" aria-label={trans('Check every')}>
                                    {intervals.map((seconds) => (
                                        <button
                                            key={seconds}
                                            type="button"
                                            className={cn('cursor-pointer disabled:cursor-not-allowed disabled:opacity-40', focusRing)}
                                            aria-pressed={form.data.interval === seconds}
                                            disabled={seconds < minInterval}
                                            title={seconds < minInterval ? (selfHosted ? trans('Not on this install') : trans('Not on your plan')) : undefined}
                                            onClick={() => form.setData('interval', seconds)}
                                        >
                                            {every(seconds)}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <InputError message={errors.interval} />
                        </div>

                        <button
                            type="button"
                            className={cn('flex cursor-pointer items-center gap-1 self-start text-[13px]/5 font-medium text-(--ds-text-secondary) hover:text-(--ds-text)', focusRing)}
                            aria-expanded={more}
                            onClick={() => setMore(!more)}
                        >
                            <ChevronRight className={cn('size-3.5 transition-transform', more && 'rotate-90')} />
                            {trans('More options') + ' '}
                        </button>

                        {more ? (
                            <div className="flex flex-col divide-y divide-(--ds-divider) rounded-[10px] border border-(--ds-border)">
                                {form.data.type === 'http' ? (
                                    <>
                                        <div className="flex flex-col gap-2 px-4 py-3">
                                            <div className="flex items-center justify-between gap-4">
                                                <span className="flex flex-col">
                                                    <span className="text-[13px]/5 font-medium">{' ' + trans('Exact status code') + ' '}</span>
                                                    <span className="text-xs/4 text-(--ds-text-muted)">{' ' + trans('Otherwise any 2xx or 3xx is up.') + ' '}</span>
                                                </span>
                                                <ToggleSwitch
                                                    value={expectExact}
                                                    onValueChange={(on) => form.setData('expected_status', on ? 200 : undefined)}
                                                    label={trans('Expect an exact status code')}
                                                />
                                            </div>
                                            {expectExact ? (
                                                <Input
                                                    value={form.data.expected_status ?? ''}
                                                    onChange={(e) => form.setData('expected_status', toNumber(e.target.value))}
                                                    type="number"
                                                    min="100"
                                                    max="599"
                                                    aria-label={trans('Status code')}
                                                    className="w-28 font-ui-mono text-[13px]"
                                                />
                                            ) : null}
                                            <InputError message={errors.expected_status} />
                                        </div>
                                        <div className="flex flex-col gap-1.5 px-4 py-3">
                                            <label htmlFor="monitor-keyword" className="text-[13px]/5 font-medium">
                                                {' ' + trans('Page must contain') + ' '}
                                            </label>
                                            <Input
                                                id="monitor-keyword"
                                                value={form.data.keyword}
                                                onChange={(e) => form.setData('keyword', e.target.value)}
                                                maxLength={200}
                                                placeholder={trans('Add to cart')}
                                                autoComplete="off"
                                            />
                                            <span className="text-xs/4 text-(--ds-text-muted)">
                                                {' ' + trans('Catches a page that loads but shows an error. Not case-sensitive.') + ' '}
                                            </span>
                                            <InputError message={errors.keyword} />
                                        </div>
                                    </>
                                ) : null}

                                <div className="flex items-center justify-between gap-4 px-4 py-3">
                                    <label htmlFor="monitor-timeout" className="text-[13px]/5 font-medium">
                                        {' ' + trans('Time out after') + ' '}
                                    </label>
                                    <SelectMenu
                                        id="monitor-timeout"
                                        value={form.data.timeout}
                                        onValueChange={(value: number) => form.setData('timeout', value)}
                                        options={[
                                            { value: 5, label: trans('5 seconds') },
                                            { value: 10, label: trans('10 seconds') },
                                            { value: 15, label: trans('15 seconds') },
                                            { value: 30, label: trans('30 seconds') },
                                        ]}
                                        className="ds-raised-button h-8 text-[13px]"
                                    />
                                </div>

                                {machines.length ? (
                                    <div className="flex items-center justify-between gap-4 px-4 py-3">
                                        <span className="flex flex-col">
                                            <label htmlFor="monitor-machine" className="text-[13px]/5 font-medium">
                                                {' ' + trans('Runs on') + ' '}
                                            </label>
                                            <span className="text-xs/4 text-(--ds-text-muted)">{' ' + trans('Lists it on that machine’s status page.') + ' '}</span>
                                        </span>
                                        <SelectMenu
                                            id="monitor-machine"
                                            value={form.data.machine_id}
                                            options={machineOptions}
                                            className="ds-raised-button h-8 max-w-44 text-[13px]"
                                            onValueChange={chooseMachine}
                                        />
                                    </div>
                                ) : null}

                                <div className="flex items-center justify-between gap-4 px-4 py-3">
                                    <span className="flex flex-col">
                                        <span className="text-[13px]/5 font-medium">{' ' + trans('Alerts') + ' '}</span>
                                        <span className="text-xs/4 text-(--ds-text-muted)">{trans("When it goes down and when it's back.")}</span>
                                    </span>
                                    <ToggleSwitch value={form.data.alerts} onValueChange={(value) => form.setData('alerts', value)} label={trans('Send alerts for this monitor')} />
                                </div>
                            </div>
                        ) : null}
                    </div>

                    <div className="flex items-center gap-2 border-t border-(--ds-border) px-4 py-3">
                        <span className="grow" />
                        <AppButton size="sm" variant="quiet" onClick={() => onOpenChange?.(false)}>
                            {' ' + trans('Cancel') + ' '}
                        </AppButton>
                        <SubmitButton label={monitor ? trans('Save') : trans('Add monitor')} busyLabel="Saving…" processing={form.processing} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
