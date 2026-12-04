'use client';

/** resources/js/layouts/workspace/WorkspaceSettingsLayout.vue (its <style> is in styles/components.css). */
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import DashCustomSidebar from '@/ui/components/dash/DashCustomSidebar';
import DashHeader from '@/ui/components/dash/DashHeader';
import SettingsMobileNav from '@/ui/components/workspace/settings/SettingsMobileNav';
import SettingsSidebar from '@/ui/components/workspace/settings/SettingsSidebar';
import { SETTINGS_SECTIONS } from '@/ui/components/workspace/settings/sections';
import { backHref, useSettingsNav } from '@/ui/components/workspace/settingsNav';
import type { DashCrumb } from '@/ui/composables/useDashShell';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import type { Workspace } from '@/ui/types';

function revealHash(): void {
    const id = window.location.hash.slice(1);
    const target = id ? document.getElementById(id) : null;

    if (!target) {
        return;
    }

    target.scrollIntoView({ block: 'start', behavior: 'smooth' });
    target.classList.remove('settings-found');
    void target.offsetWidth;
    target.classList.add('settings-found');
}

/** Vue's nextTick(revealHash): once the new page has rendered. */
function revealHashSoon(): void {
    window.requestAnimationFrame(revealHash);
}

export default function WorkspaceSettingsLayout({ children }: { children?: ReactNode; [prop: string]: unknown }) {
    const page = usePage<{ workspace: Workspace }>();
    const groups = useSettingsNav();

    let current: { group: (typeof groups)[number]; item: (typeof groups)[number]['items'][number] } | null = null;
    for (const group of groups) {
        const item = group.items.find((entry) => entry.current);

        if (item) {
            current = { group, item };
            break;
        }
    }

    const ownSidebar = current?.group.inSidebar !== false;

    const settingsHref = groups[0]?.items[0]?.href;

    let crumbs: DashCrumb[] | undefined;
    if (current) {
        const { group, item } = current;

        crumbs = [group.inSidebar ? { label: trans('Settings'), href: settingsHref } : { label: group.label, href: group.href }, { label: item.label }];
    }

    useEffect(() => {
        revealHashSoon();

        return router.on('navigate', () => {
            revealHashSoon();
        });
    }, []);

    return (
        <SETTINGS_SECTIONS.Provider value={true}>
            <DashHeader crumbs={crumbs} />

            {ownSidebar ? (
                <DashCustomSidebar>
                    <SettingsSidebar groups={groups} backHref={backHref(page.props.workspace.slug)} backLabel={trans('Back to :name', { name: String(page.props.workspace.name) })} />
                </DashCustomSidebar>
            ) : null}

            <div data-theme-part="page" className="workspace-panel mx-auto flex min-h-full w-full max-w-[940px] flex-col px-5 pt-5 pb-16 font-ui text-fg-secondary sm:px-10 lg:pt-9">
                {ownSidebar ? <SettingsMobileNav className="mb-6 lg:hidden" groups={groups} /> : null}

                {current ? (
                    <header data-theme-part="page-header" className="flex flex-col gap-1 pb-2">
                        <h1 data-theme-part="page-title" className="text-[20px]/7 font-medium tracking-[-0.015em] text-fg-primary">
                            {current.item.label}
                        </h1>
                        {current.item.description ? <p className="text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">{current.item.description}</p> : null}
                    </header>
                ) : null}

                <div className="settings-body flex min-w-0 flex-col">{children}</div>
            </div>
        </SETTINGS_SECTIONS.Provider>
    );
}
