/** resources/js/components/machines/AppLimitsDialog.vue */
import { useEffect, useEffectEvent, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import { appButtonClasses } from '@/ui/lib/appButton';
import { describe, networkMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';

export type AppLimits = {
    setting: { cpus: number | null; memoryMb: number | null } | null;
    applied: { cpus: number | null; memoryMb: number | null } | null;
    unavailable: string | null;
    max: { cpus: number | null; memoryMb: number | null };
};

/** v-model:open → open / onOpenChange; emit('saved', jobId) → onSaved(jobId). */
type Props = {
    machineId: number;
    app: string;
    limits: AppLimits;
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    onSaved?: (jobId: string | null) => void;
};

const unitOptions = [
    { value: 'MB' as const, label: 'MB' },
    { value: 'GB' as const, label: 'GB' },
];

/** 8192 as "8 GB", 1536 as "1.5 GB", 512 as "512 MB". */
function size(mb: number): string {
    if (mb < 1024) return `${mb} MB`;

    return `${Number((mb / 1024).toFixed(1))} GB`;
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function AppLimitsDialog({ machineId, app, limits, open, onOpenChange, onSaved }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();

    const [cpus, setCpus] = useState('');
    const [memory, setMemory] = useState('');
    const [unit, setUnit] = useState<'MB' | 'GB'>('MB');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const memoryMb = (() => {
        const value = Number.parseFloat(memory);
        if (!memory.trim() || Number.isNaN(value)) return null;

        return Math.round(unit === 'GB' ? value * 1024 : value);
    })();

    const onOpen = useEffectEvent(() => {
        const setting = limits.setting;
        setCpus(setting?.cpus ? String(setting.cpus) : '');
        const mb = setting?.memoryMb ?? null;
        if (mb && mb >= 1024 && mb % 1024 === 0) {
            setUnit('GB');
            setMemory(String(mb / 1024));
        } else {
            setUnit('MB');
            setMemory(mb ? String(mb) : '');
        }
        setError(null);
    });

    useEffect(() => {
        if (!open) return;
        const start = setTimeout(onOpen);

        return () => clearTimeout(start);
    }, [open]);

    async function save(): Promise<void> {
        setBusy(true);
        setError(null);
        const response = await fetch(
            onWorkspace(
                appsRoutes.limits({
                    workspace: page.props.workspace.slug,
                    machine: machineId,
                    service: app,
                }),
            ).url,
            {
                method: 'PUT',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({
                    // Text that isn't a number goes as typed, so the server answers with a validation error.
                    cpus: cpus.trim() === '' ? null : Number.isFinite(Number(cpus)) ? Number(cpus) : cpus.trim(),
                    memory_mb: memoryMb,
                }),
            },
        ).catch(() => null);
        setBusy(false);
        const body = (await response?.json().catch(() => null)) as {
            jobId?: string | null;
        } | null;
        if (!response?.ok) {
            setError(response ? describe(response.status, body) : networkMessage());

            return;
        }
        onOpenChange?.(false);
        if (body?.jobId) {
            toast.success(trans('Deploying it again with the new limits.'));
        }
        onSaved?.(body?.jobId ?? null);
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-lg">
                <form
                    className="flex flex-col"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}
                >
                    <div className="flex flex-col gap-1 p-5 pb-4">
                        <DialogTitle className="text-base/6 font-semibold">{trans('CPU and memory limits')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                            {' ' + trans('The most :name may use. Leave a field empty for no limit. Saving deploys the app again.', { name: app }) + ' '}
                        </DialogDescription>
                    </div>
                    <div className="grid gap-4 px-5 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="app-limits-cpus" className="text-xs font-medium text-(--ds-text-muted)">
                                {trans('CPUs')}
                            </label>
                            <div className="relative">
                                <Input
                                    id="app-limits-cpus"
                                    value={cpus}
                                    onChange={(event) => setCpus(event.target.value)}
                                    inputMode="decimal"
                                    autoComplete="off"
                                    placeholder={trans('No limit')}
                                    className="h-9 pr-14 text-[13px] tabular-nums"
                                />
                                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-(--ds-text-faint)">{trans('cores')}</span>
                            </div>
                            <span className="text-xs/4 text-(--ds-text-faint)">
                                {limits.max.cpus
                                    ? trans('The machine has :count cores.', {
                                          count: String(limits.max.cpus),
                                      })
                                    : trans('Like 0.5 or 2.')}
                            </span>
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="app-limits-memory" className="text-xs font-medium text-(--ds-text-muted)">
                                {trans('Memory')}
                            </label>
                            <div className="flex gap-2">
                                <Input
                                    id="app-limits-memory"
                                    value={memory}
                                    onChange={(event) => setMemory(event.target.value)}
                                    inputMode="decimal"
                                    autoComplete="off"
                                    placeholder={trans('No limit')}
                                    className="h-9 min-w-0 grow text-[13px] tabular-nums"
                                />
                                <SelectMenu value={unit} onValueChange={setUnit} className="ds-raised-button h-9 w-18 shrink-0 text-[13px]" options={unitOptions} aria-label={trans('Unit')} />
                            </div>
                            <span className="text-xs/4 text-(--ds-text-faint)">
                                {limits.max.memoryMb
                                    ? trans('The machine has :value.', {
                                          value: size(limits.max.memoryMb),
                                      })
                                    : trans('Like 512 MB.')}
                            </span>
                        </div>
                        {error ? (
                            <p className="text-[13px] text-(--ds-red) sm:col-span-2" role="alert">
                                {error}
                            </p>
                        ) : null}
                    </div>
                    <div className="mt-5 flex items-center justify-end gap-2 border-t border-(--ds-divider) px-5 py-4">
                        <button type="button" className={appButtonClasses('secondary')} onClick={() => onOpenChange?.(false)}>
                            {trans('Cancel')}
                        </button>
                        <button type="submit" className={appButtonClasses('primary')} disabled={busy}>
                            {busy ? trans('Saving…') : trans('Save and deploy')}
                        </button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
