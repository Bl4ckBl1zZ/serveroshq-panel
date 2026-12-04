/** resources/js/pages/workspace/Help.vue */
import type { ComponentType } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import SettingsItemRow from '@/ui/components/workspace/settings/SettingsItemRow';
import { useAssistant } from '@/ui/composables/useAssistant';
import { useWhatsNew } from '@/ui/composables/useWhatsNew';
import { packageModules } from '@/ui/extensions';
import { docsUrl } from '@/ui/lib/docs';
import { trans } from '@/ui/lib/i18n';
import { Head, usePage } from '@/ui/lib/inertia';
import type { SharedProps, Workspace } from '@/ui/types';

const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/workspace/Help');

const fromPackage = Object.keys(slotParts).some((path) => path.includes('/resources/js/slots/workspace/Help/main/'));

export default function Help(_props: { workspace: Workspace }) {
    const page = usePage<SharedProps & { changelog?: { unread: number } | null }>();
    const assistant = useAssistant();
    const whatsNew = useWhatsNew();

    const docs = docsUrl(page.props.docsUrl);
    const source = page.props.brand?.source ?? null;
    const issues = source && /^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/.test(source) ? `${source.replace(/\/$/, '')}/issues` : source;

    if (fromPackage) {
        return (
            <>
                <Head title={trans('Help')} />
                <div className="h-full min-h-0">
                    <ExtensionSlot name="workspace/Help/main" parts={slotParts} />
                </div>
            </>
        );
    }

    return (
        <>
            <Head title={trans('Help')} />
            <DashHeader crumbs={[{ label: trans('Help') }]} />

            <div className="mx-auto flex w-full max-w-[720px] flex-col px-5 pt-5 pb-16 font-ui sm:px-10 lg:pt-9">
                <header className="flex flex-col gap-1 pb-6">
                    <h1 className="text-[20px]/7 font-medium tracking-[-0.015em] text-fg-primary">{trans('Help')}</h1>
                    <p className="text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">
                        {trans('Stuck on something? Ask AI, read the docs or ask the people who make ServerOS.')}
                    </p>
                </header>

                <div className="dash-card flex flex-col">
                    <SettingsItemRow
                        title={trans('Ask AI')}
                        description={trans('Ask about your machines and services, or how something in ServerOS works.')}
                        icon={<FilledIcon name="sparkle-fill" className="text-fg-tertiary" />}
                        actions={<DashButton label={trans('Ask AI')} onClick={() => assistant.toggle()} />}
                    />

                    <SettingsItemRow
                        title={trans('Docs')}
                        description={trans('Guides for connecting machines, deploying and everything after.')}
                        icon={<FilledIcon name="docs-fill" className="text-fg-tertiary" />}
                        actions={<DashButton href={docs} external label={trans('Open docs')} />}
                    />

                    {page.props.changelog ? (
                        <SettingsItemRow
                            title={trans('What’s new')}
                            description={whatsNew.unread ? trans(':count updates you haven’t seen.', { count: String(whatsNew.unread) }) : trans('What changed in ServerOS lately.')}
                            icon={<FilledIcon name="history" className="text-fg-tertiary" />}
                            actions={<DashButton label={trans('See what’s new')} onClick={() => whatsNew.show()} />}
                        />
                    ) : null}

                    {issues ? (
                        <SettingsItemRow
                            title={trans('Report a bug')}
                            description={trans('ServerOS is open source. Bugs and questions go to its issues on GitHub.')}
                            icon={<BrandLogo name="github" />}
                            actions={<DashButton href={issues} external label={trans('Open issues')} />}
                        />
                    ) : null}

                    {page.props.feedbackUrl ? (
                        <SettingsItemRow
                            title={trans('Ideas')}
                            description={trans('Suggest a feature, or vote for what comes next.')}
                            icon={<FilledIcon name="plus-fill" className="text-fg-tertiary" />}
                            actions={<DashButton href={`${page.props.feedbackUrl}/`} external label={trans('Share an idea')} />}
                        />
                    ) : null}

                    {page.props.statusUrl ? (
                        <SettingsItemRow
                            title={trans('ServerOS status')}
                            description={trans('Whether ServerOS itself is up right now.')}
                            icon={<FilledIcon name="monitors-fill" className="text-fg-tertiary" />}
                            actions={<DashButton href={page.props.statusUrl} external label={trans('Open status')} />}
                        />
                    ) : null}
                </div>
            </div>
        </>
    );
}
