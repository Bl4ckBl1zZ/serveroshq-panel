'use client';

/** resources/js/components/workspace/ThemeDraftBar.vue */
import { useState } from 'react';
import AppButton from '@/ui/components/workspace/AppButton';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import type { WorkspaceTheme } from '@/ui/lib/workspaceTheme';
import { publish as publishRoute } from '@/ui/routes/workspace/settings/theme';
import { destroy as destroyDraft } from '@/ui/routes/workspace/settings/theme/draft';

export default function ThemeDraftBar() {
    const page = usePage<{
        workspaceTheme?: WorkspaceTheme | null;
        workspace: { slug: string };
    }>();
    const editClasses = appButtonClasses('secondary', 'sm');

    const theme = page.props.workspaceTheme ?? null;
    const onThemePage = page.component === 'workspace/settings/Theme';
    const [busy, setBusy] = useState(false);

    const shown = theme !== null && !onThemePage && (theme.draft || theme.off);

    function act(method: 'post' | 'delete', url: string): void {
        setBusy(true);
        router.visit(url, {
            method,
            preserveScroll: true,
            preserveState: true,
            onFinish: () => setBusy(false),
        });
    }

    function discard(): void {
        act('delete', onWorkspace({ url: destroyDraft.url(page.props.workspace.slug), method: 'delete' }).url);
    }

    function publish(): void {
        act('post', onWorkspace({ url: publishRoute.url(page.props.workspace.slug), method: 'post' }).url);
    }

    function turnBackOn(): void {
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full reload, as in the Vue component
        window.location.href = `${window.location.pathname}?theme=on`;
    }

    if (!shown || !theme) {
        return null;
    }

    return (
        <div
            role="status"
            className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-[14px] border border-(--ds-border) bg-(--ds-frame) py-2 pr-2 pl-4 font-ui text-[13px]/5 text-(--ds-text) shadow-[0_8px_30px_-12px_rgb(0_0_0/0.35)]"
        >
            {theme.off ? (
                <>
                    <span>{trans('Custom theme is off in this browser.')}</span>
                    <AppButton size="sm" onClick={turnBackOn}>
                        {trans('Turn it back on')}
                    </AppButton>
                </>
            ) : (
                <>
                    <span>{trans('You’re trying a theme only you can see.')}</span>
                    <div className="flex items-center gap-1.5">
                        <AppButton size="sm" variant="quiet" disabled={busy} onClick={discard}>
                            {trans('Discard')}
                        </AppButton>
                        <Link href={theme.settingsUrl} className={editClasses}>
                            {trans('Edit')}
                        </Link>
                        <AppButton size="sm" variant="primary" disabled={busy} onClick={publish}>
                            {trans('Publish')}
                        </AppButton>
                    </div>
                </>
            )}
        </div>
    );
}
