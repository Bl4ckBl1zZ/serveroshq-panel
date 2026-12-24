'use client';

/** resources/js/layouts/ViewingAsFrame.vue */
import { useState } from 'react';
import type { ReactNode } from 'react';
import PanelRestartScreen from '@/ui/components/PanelRestartScreen';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { SolarEye as Eye } from '@/ui/lib/solarAuthIcons';

export default function ViewingAsFrame({ children }: { children?: ReactNode; [prop: string]: unknown }) {
    const page = usePage<{
        viewingAs: { name: string; email: string; admin: string | null } | null;
    }>();
    const viewingAs = page.props.viewingAs;
    const [leaving, setLeaving] = useState(false);

    function leave(): void {
        router.post(
            '/admin/return',
            {},
            {
                onStart: () => setLeaving(true),
                onFinish: () => setLeaving(false),
            },
        );
    }

    return (
        <>
            {children}
            <PanelRestartScreen />
            {viewingAs ? (
                <div className="fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4" role="status">
                    <div className="ds-root flex max-w-full items-center gap-3 rounded-[10px] border border-(--ds-border-strong) bg-(--ds-panel) py-2 pr-2 pl-3.5 font-ui text-[13px]/5 text-(--ds-text) shadow-lg">
                        <Eye className="size-4 shrink-0 text-(--ds-amber)" strokeWidth={1.75} />
                        <span className="min-w-0 truncate">
                            {' ' + trans('Viewing as') + ' '}
                            <span className="font-medium">{viewingAs.name}</span>
                            <span className="text-(--ds-text-muted)"> · {viewingAs.email}</span>
                        </span>
                        <button type="button" className={appButtonClasses('primary', 'sm')} disabled={leaving} onClick={leave}>
                            {leaving ? trans('Returning…') : trans('Back to admin')}
                        </button>
                    </div>
                </div>
            ) : null}
        </>
    );
}
