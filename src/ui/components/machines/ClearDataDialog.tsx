import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import TickBox from '@/ui/components/workspace/TickBox';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export type DataKind = 'logs' | 'metrics' | 'services';

const allKinds: DataKind[] = ['logs', 'metrics', 'services'];

export default function ClearDataDialog({
    open = false,
    onOpenChange,
    machines,
    kinds,
    sizes,
    onDone,
}: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    machines: { id: number; name: string }[];
    kinds: DataKind[];
    sizes?: Partial<Record<DataKind, string>>;
    onDone?: () => void;
}) {
    const [chosen, setChosen] = useState<DataKind[]>([]);
    const [confirmation, setConfirmation] = useState('');
    const [processing, setProcessing] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    // Vue's watch(open): every time it opens, start from the kinds asked for.
    const [wasOpen, setWasOpen] = useState(open);
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setChosen([...kinds]);
            setConfirmation('');
            setErrors({});
        }
    }

    const labels: Record<DataKind, string> = {
        logs: trans('Logs'),
        metrics: trans('Usage history'),
        services: trans('Discovered services'),
    };

    const hints: Record<DataKind, string> = {
        logs: trans('Every log line it has sent, and the chart’s counts of them.'),
        metrics: trans('CPU, memory, disk and per-service usage charts. They start again from now.'),
        services: trans('Services nobody adopted or deployed, open ports and firewall rules. ServerOS will find what’s running again on the next scan.'),
    };

    function toggle(kind: DataKind, on: boolean): void {
        setChosen((current) => (on ? allKinds.filter((k) => k === kind || current.includes(k)) : current.filter((k) => k !== kind)));
    }

    const single = machines.length === 1 ? machines[0] : null;
    const everything = chosen.length === allKinds.length;
    const needsName = single !== null && everything;

    const title = (() => {
        if (!single) {
            return trans('Clear collected data from :count machines?', { count: String(machines.length) });
        }
        if (everything || chosen.length !== 1) {
            return trans('Clear what :name has collected?', { name: single.name });
        }

        const titles: Record<DataKind, string> = {
            logs: trans('Clear logs from :name?', { name: single.name }),
            metrics: trans('Clear usage history from :name?', { name: single.name }),
            services: trans('Clear discovered services from :name?', { name: single.name }),
        };

        return titles[chosen[0]];
    })();

    function submit(): void {
        if (processing || chosen.length === 0) return;
        if (needsName && confirmation !== single?.name) return;

        const options = {
            preserveScroll: true,
            preserveState: true,
            onStart: () => setProcessing(true),
            onFinish: () => setProcessing(false),
            onError: (bag: Record<string, string>) => setErrors(bag),
            onSuccess: () => {
                onOpenChange?.(false);
                onDone?.();
            },
        };

        if (single) {
            router.post(workspacePath(`/machines/${single.id}/collected-data`), { kinds: chosen, confirm: confirmation }, options);
        } else {
            router.post(workspacePath('/machines/collected-data'), { machines: machines.map((m) => m.id), kinds: chosen }, options);
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>
                        {single
                            ? trans('It stays connected, and its settings, adopted services, deploys and backups are kept. This can’t be undone.')
                            : trans('They stay connected, and their settings, adopted services, deploys and backups are kept. This can’t be undone.')}
                    </DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    {!single ? (
                        <ul className="max-h-28 overflow-y-auto text-[13px]/5 text-(--ds-text-secondary)" aria-label={trans('Machines')}>
                            {machines.map((machine) => (
                                <li key={machine.id} className="truncate font-ui-mono">
                                    {machine.name}
                                </li>
                            ))}
                        </ul>
                    ) : null}

                    <ul className="overflow-hidden rounded-[10px] border border-(--ds-border)">
                        {allKinds.map((kind) => (
                            <li key={kind} className="border-t border-(--ds-border) first:border-t-0">
                                <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 text-[13px]/5 hover:bg-(--ds-row-hover)">
                                    <span className="pt-0.5">
                                        <TickBox value={chosen.includes(kind)} onValueChange={(on) => toggle(kind, on)} />
                                    </span>
                                    <span className="flex min-w-0 grow flex-col">
                                        <span className="flex flex-wrap items-baseline gap-x-2">
                                            <span className="font-medium">{labels[kind]}</span>
                                            {sizes?.[kind] ? <span className="text-xs text-(--ds-text-muted) tabular-nums">{sizes[kind]}</span> : null}
                                        </span>
                                        <span className="text-(--ds-text-muted)">{hints[kind]}</span>
                                    </span>
                                </label>
                            </li>
                        ))}
                    </ul>
                    <InputError message={errors.kinds ?? errors.machines} />

                    {needsName ? (
                        <div className="grid gap-2">
                            <label htmlFor="clear-data-confirm" className="text-[13px]/5">
                                {' ' + trans('Type')} <span className="font-ui-mono text-(--ds-text)">{single?.name}</span> {trans('to confirm.') + ' '}
                            </label>
                            <Input
                                id="clear-data-confirm"
                                value={confirmation}
                                onChange={(event) => setConfirmation(event.target.value)}
                                autoComplete="off"
                                spellCheck={false}
                                className="font-ui-mono"
                            />
                            <InputError message={errors.confirm} />
                        </div>
                    ) : null}

                    <div className="flex justify-end gap-2">
                        <AppButton size="sm" onClick={() => onOpenChange?.(false)}>
                            {' ' + trans('Cancel') + ' '}
                        </AppButton>
                        <DangerButton
                            label={trans('Clear')}
                            busyLabel={trans('Clearing…')}
                            processing={processing}
                            disabled={!processing && (chosen.length === 0 || (needsName && confirmation !== single?.name))}
                        />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
