/** resources/js/components/install/StatusIcon.vue */
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import type { Status } from './types';

export default function StatusIcon({ status, className }: { status: Status; className?: string }) {
    const tone = {
        ok: { color: 'text-status-live', label: trans('Good') },
        warn: { color: 'text-status-pending', label: trans('Worth a look') },
        fail: { color: 'text-status-down', label: trans('Needs fixing') },
    }[status];

    return (
        <svg viewBox="0 0 16 16" fill="none" className={cn('size-4 shrink-0', tone.color, className)} role="img" aria-label={tone.label}>
            <rect width="16" height="16" rx="8" fill="currentColor" fillOpacity="0.16" />
            <rect x="0.25" y="0.25" width="15.5" height="15.5" rx="7.75" stroke="currentColor" strokeOpacity="0.45" strokeWidth="0.5" />
            {status === 'ok' ? (
                <path d="M4.5 8.1L6.9 10.5L11.5 5.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            ) : status === 'warn' ? (
                <path d="M8 4.85V8.25M8 11.05V11.15" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            ) : (
                <path d="M5.5 5.5L10.5 10.5M10.5 5.5L5.5 10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            )}
        </svg>
    );
}
