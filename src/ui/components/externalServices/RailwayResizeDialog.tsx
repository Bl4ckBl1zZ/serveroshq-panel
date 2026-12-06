/**
 * Changes the CPU and memory each replica of a service imported from Railway may use, and how
 * many replicas run (PUT workspace.external-services.railway.resources). Only what changed is
 * sent; Railway's refusals and the fields' errors show in it.
 */
import { useState } from 'react';
import type { FormEvent } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import { RAILWAY_BOUNDS, railwayResizeBody, railwaySizeLabel } from '@/ui/components/externalServices/railway';
import type { RailwayLimitsProp, RailwayOverview, RailwayResourcesBody, RailwaySizeForm, RailwaySizeNow } from '@/ui/components/externalServices/railway';
import type { RailwayBusy, RailwayResizeOptions } from '@/ui/components/externalServices/useRailwayActions';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';

type Props = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    name: string;
    overview: RailwayOverview;
    /** The deferred `railwayLimits`, undefined while it loads. */
    limits: RailwayLimitsProp | undefined;
    /** False while the account's token is failing. */
    writable: boolean;
    busy: RailwayBusy;
    onResize: (body: RailwayResourcesBody, options: RailwayResizeOptions) => void;
};

const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary tabular-nums shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)] disabled:text-fg-faint';
const labelClass = 'text-[12.5px]/4 text-fg-tertiary';
const errorClass = 'text-[12px]/4 text-status-down';

function formOf(now: RailwaySizeNow): RailwaySizeForm {
    const text = (value: number | null): string => (value === null ? '' : String(value));

    return { vcpus: text(now.vcpus), memoryGb: text(now.memoryGb), replicas: text(now.replicas) };
}

export default function RailwayResizeDialog({ open, onOpenChange, name, overview, limits, writable, busy, onResize }: Props) {
    const now: RailwaySizeNow = {
        vcpus: limits?.limits?.vcpus ?? null,
        memoryGb: limits?.limits?.memoryGb ?? null,
        replicas: overview.details?.replicas ?? null,
    };
    const hasVolume = (overview.details?.volumes ?? []).length > 0;

    const [form, setForm] = useState<RailwaySizeForm>(() => formOf(now));
    const [errors, setErrors] = useState<Record<string, string>>({});

    useWatch(open, (shown) => {
        if (!shown) return;
        setForm(formOf(now));
        setErrors({});
    });

    // A service with a volume runs one replica, so its replicas aren't sent.
    const body = railwayResizeBody(hasVolume ? { ...form, replicas: '' } : form, now);
    const changed = Object.keys(body).length > 0;
    const size = railwaySizeLabel(limits?.limits);
    const replicas = now.replicas === null ? null : now.replicas === 1 ? trans('1 replica') : trans(':count replicas', { count: String(now.replicas) });

    function set(key: keyof RailwaySizeForm, value: string): void {
        setForm((current) => ({ ...current, [key]: value }));
    }

    function submit(e: FormEvent): void {
        e.preventDefault();
        if (!changed || !writable || busy !== null) return;
        setErrors({});
        onResize(body, { onSuccess: () => onOpenChange(false), onError: setErrors });
    }

    const fields: { key: keyof RailwaySizeForm; error: string; label: string; step: string; max: number; placeholder?: string; disabled?: boolean }[] = [
        { key: 'vcpus', error: 'vcpus', label: trans('CPU (vCPU)'), step: '0.5', max: RAILWAY_BOUNDS.vcpus[1], placeholder: trans('Default') },
        { key: 'memoryGb', error: 'memory_gb', label: trans('Memory (GB)'), step: '0.5', max: RAILWAY_BOUNDS.memoryGb[1], placeholder: trans('Default') },
        { key: 'replicas', error: 'replicas', label: trans('Replicas'), step: '1', max: RAILWAY_BOUNDS.replicas[1], disabled: hasVolume },
    ];

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="workspace-panel ds-modal flex max-h-[calc(100svh-2rem)] flex-col gap-0 overflow-hidden !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[520px]"
                showCloseButton={false}
            >
                <div className="flex items-start gap-3 pt-[18px] pr-4 pb-4 pl-5">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Change the size of :name', { name })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">{trans('What each replica may use, and how many replicas run.')}</DialogDescription>
                    </div>
                    <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                </div>

                {/* Typed decimals are fine; Railway's limits are checked on the server. */}
                <form className="flex min-h-0 flex-1 flex-col" noValidate onSubmit={submit}>
                    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 pb-[18px]">
                        <div className="flex flex-col rounded-[10px] border-[0.5px] border-edge-card bg-surface-card px-3 py-2">
                            <span className="text-[12px]/4 text-fg-muted">{trans('Now')}</span>
                            <span className="text-[13px]/5 font-medium text-fg-primary">{[size ?? '–', replicas].filter(Boolean).join(' · ')}</span>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            {fields.map((field) => (
                                <label key={field.key} className="flex flex-col gap-1.5">
                                    <span className={labelClass}>{field.label}</span>
                                    <input
                                        value={form[field.key]}
                                        type="number"
                                        inputMode={field.key === 'replicas' ? 'numeric' : 'decimal'}
                                        min="0"
                                        max={field.max}
                                        step={field.step}
                                        placeholder={field.placeholder}
                                        disabled={field.disabled}
                                        aria-invalid={errors[field.error] ? true : undefined}
                                        className={fieldClass}
                                        onChange={(e) => set(field.key, e.target.value)}
                                    />
                                    {errors[field.error] ? (
                                        <span className={errorClass} role="alert">
                                            {errors[field.error]}
                                        </span>
                                    ) : null}
                                </label>
                            ))}
                        </div>

                        <p className="text-[12px]/4 text-fg-muted">
                            {[
                                trans('CPU is a number of vCPU from :min to :max.', { min: RAILWAY_BOUNDS.vcpus[0], max: RAILWAY_BOUNDS.vcpus[1] }),
                                trans('Memory is a number of GB from :min to :max.', { min: RAILWAY_BOUNDS.memoryGb[0], max: RAILWAY_BOUNDS.memoryGb[1] }),
                                hasVolume
                                    ? trans(':name has a volume, so Railway runs it as one replica.', { name })
                                    : trans('Replicas is a whole number from :min to :max.', { min: RAILWAY_BOUNDS.replicas[0], max: RAILWAY_BOUNDS.replicas[1] }),
                            ].join(' ')}
                        </p>

                        {limits?.limits === null && limits.error ? <p className="text-[12px]/4 text-fg-muted">{limits.error}</p> : null}

                        <p className="flex items-start gap-2.5 rounded-[8px] border-[0.5px] border-[rgba(245,168,51,0.22)] bg-[rgba(245,168,51,0.07)] px-3 py-2.5 text-[12px]/[18px] text-fg-secondary">
                            <FilledIcon name="info-fill" size={14} className="mt-0.5 shrink-0 text-[#f5a833]" />
                            <span>{trans('Railway applies a new size at the next deploy, so ServerOS redeploys :name now if it’s running.', { name })}</span>
                        </p>

                        {errors.railway ? (
                            <p className="text-[12.5px]/[18px] text-status-down" role="alert">
                                {errors.railway}
                            </p>
                        ) : null}
                    </div>
                    <div className="flex shrink-0 items-center justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                        <DashButton label={trans('Cancel')} onClick={() => onOpenChange(false)} />
                        <DashButton
                            type="submit"
                            variant="primary"
                            label={trans('Change size')}
                            loading={busy === 'resize'}
                            disabled={!changed || !writable || (busy !== null && busy !== 'resize')}
                        />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}