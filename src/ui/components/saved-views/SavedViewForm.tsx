/** resources/js/components/saved-views/SavedViewForm.vue */
import { useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { SavedViewSummaryRow } from '@/ui/composables/useSavedViews';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export default function SavedViewForm({
    title,
    name,
    submitLabel,
    summary,
    busy,
    error,
    onSubmit,
    onCancel,
}: {
    title: string;
    name: string;
    submitLabel: string;
    summary?: SavedViewSummaryRow[];
    busy?: boolean;
    error?: string | null;
    onSubmit?: (name: string) => void;
    onCancel?: () => void;
}) {
    const [value, setValue] = useState(name);
    const input = useRef<HTMLInputElement>(null);

    useEffect(() => {
        const frame = requestAnimationFrame(() => {
            input.current?.focus();
            input.current?.select();
        });
        return () => cancelAnimationFrame(frame);
    }, []);

    function submit(): void {
        const trimmed = value.trim();
        if (trimmed) onSubmit?.(trimmed);
    }

    return (
        <form
            className="flex w-[300px] flex-col font-ui"
            onSubmit={(e) => {
                e.preventDefault();
                submit();
            }}
        >
            <div className="flex flex-col gap-2.5 p-3.5 pb-3">
                <p className="text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{title}</p>
                <label className="dash-field">
                    <span className="sr-only">{trans('View name')}</span>
                    <input
                        ref={input}
                        value={value}
                        onChange={(e) => setValue(e.target.value)}
                        maxLength={60}
                        required
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={trans('New view')}
                        aria-invalid={error ? true : undefined}
                    />
                </label>
                {error ? <p className="text-[12px]/4 text-status-down">{error}</p> : null}
            </div>

            {summary?.length ? (
                <div className="border-t-[0.5px] border-edge-row px-3.5 pt-2.5 pb-3">
                    <p className="text-[12px]/4 text-fg-muted">{trans('What’s saved')}</p>
                    <dl className="mt-1.5 flex flex-col">
                        {summary.map((row) => (
                            <div key={row.label} className="flex h-6 items-center gap-2 text-[12.5px]/4">
                                <FilledIcon name={row.icon} size={14} className="shrink-0 text-fg-muted" />
                                <dt className="w-[84px] shrink-0 text-fg-tertiary">{row.label}</dt>
                                <dd className={cn('min-w-0 truncate', row.empty ? 'text-fg-faint' : 'font-medium tracking-[-0.01em] text-fg-primary')} title={row.empty ? undefined : row.value}>
                                    {row.value}
                                </dd>
                            </div>
                        ))}
                    </dl>
                </div>
            ) : null}

            <div className="flex justify-end gap-2 border-t-[0.5px] border-edge-row bg-surface-card-footer px-3.5 py-2.5">
                <DashButton size="sm" label={trans('Cancel')} onClick={() => onCancel?.()} />
                <DashButton size="sm" type="submit" variant="primary" label={submitLabel} loading={busy} disabled={!value.trim()} />
            </div>
        </form>
    );
}
