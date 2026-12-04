/** resources/js/components/LastUsedPill.vue */
import { trans } from '@/ui/lib/i18n';

/** className falls through to the root, appended as Vue does (no tailwind-merge). */
export default function LastUsedPill({ className }: { className?: string }) {
    return (
        <span
            className={'rounded-full bg-(--ds-hover) px-1.5 text-[11px]/4 font-medium text-(--ds-text-muted)' + (className ? ` ${className}` : '')}
            data-test="last-used"
        >
            {trans('Last used')}
        </span>
    );
}
