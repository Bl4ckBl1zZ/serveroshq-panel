/** resources/js/components/AuthDivider.vue */
import { trans } from '@/ui/lib/i18n';

export default function AuthDivider({ label }: { label?: string }) {
    return (
        <div className="my-6 flex items-center gap-3" role="separator">
            <span className="h-px grow bg-(--ds-divider)" />
            <span className="text-[13px]/4 text-(--ds-text-faint)">{label ?? trans('or')}</span>
            <span className="h-px grow bg-(--ds-divider)" />
        </div>
    );
}
