'use client';

/** resources/js/components/SsoSteer.vue */
import { KeyRound } from 'lucide-react';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';

export default function SsoSteer() {
    const page = usePage<{
        ssoSteer?: { workspace: string; url: string } | null;
    }>();
    const ssoSteer = page.props.ssoSteer ?? null;

    if (!ssoSteer) return null;

    return (
        <div className="mb-4 flex flex-col gap-2.5 rounded-lg border border-(--ds-border) px-3.5 py-3 text-center">
            <p className="text-[13px]/5 text-(--ds-text-secondary)">{trans('Sign in with your :workspace account instead.', { workspace: ssoSteer.workspace })}</p>
            <a href={ssoSteer.url} className={appButtonClasses('primary', 'md', 'w-full')}>
                <KeyRound className="size-4" strokeWidth={1.75} />
                {trans('Continue with SSO')}
            </a>
        </div>
    );
}
