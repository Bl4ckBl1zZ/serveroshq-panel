'use client';

/* eslint-disable @next/next/no-img-element -- a person's avatar and locale flags, as in the Vue component */
/** resources/js/components/workspace/AccountMenu.vue */
import { DropdownMenu as Menu } from 'radix-ui';
import { useRef } from 'react';
import DashAvatar from '@/ui/components/dash/DashAvatar';
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import logoutFill from '@/ui/components/workspace/account/logout-fill.svg';
import moonFill from '@/ui/components/workspace/account/moon-fill.svg';
import proFill from '@/ui/components/workspace/account/pro-fill.svg';
import { useAppearance } from '@/ui/composables/useAppearance';
import type { Appearance } from '@/ui/composables/useAppearance';
import { useAssistant } from '@/ui/composables/useAssistant';
import { useWhatsNew } from '@/ui/composables/useWhatsNew';
import { docsUrl } from '@/ui/lib/docs';
import { flagUrl } from '@/ui/lib/flags';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { changeLocale } from '@/ui/lib/locale';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { logout } from '@/ui/routes';
import { edit } from '@/ui/routes/profile';
import { profile as workspaceProfile } from '@/ui/routes/workspace/settings';
import type { SharedProps, Workspace } from '@/ui/types';

type Props = {
    display?: 'full' | 'avatar' | 'sidebar';
    side?: 'top' | 'right' | 'bottom';
    align?: 'start' | 'end';
    className?: string;
};

const ROLES: Record<string, string> = {
    owner: 'Owner',
    admin: 'Admin',
    member: 'Member',
    viewer: 'Viewer',
};

const content =
    'z-50 flex w-[260px] flex-col overflow-clip rounded-[12px] border-[0.5px] border-edge-strong bg-surface-hover font-ui shadow-[0_8px_16px_-6px_rgb(0_0_0/0.6),0_1px_2px_rgb(0_0_0/0.5)] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2';
const subContent =
    'z-50 flex min-w-44 flex-col rounded-[10px] border-[0.5px] border-edge-strong bg-surface-hover p-1.5 font-ui shadow-[0_8px_16px_-6px_rgb(0_0_0/0.6),0_1px_2px_rgb(0_0_0/0.5)] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95';
const row =
    'group/row flex h-[34px] w-full cursor-pointer items-center gap-3 rounded-[7px] pr-2 pl-2.5 text-left text-[13px]/5 tracking-[-0.005em] text-fg-secondary outline-none select-none data-highlighted:bg-surface-raised data-highlighted:text-fg-primary data-[state=open]:bg-surface-raised data-[state=open]:text-fg-primary';
const subRow =
    'flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px]/5 tracking-[-0.005em] text-fg-secondary outline-none select-none data-highlighted:bg-surface-raised data-highlighted:text-fg-primary';
const icon = 'flex size-4 shrink-0 text-fg-tertiary transition-colors group-data-highlighted/row:text-fg-secondary group-data-[state=open]/row:text-fg-secondary [&>svg]:size-full';
const value = 'shrink-0 text-fg-muted';
const shortcut = 'ml-auto font-ui-mono text-[11px]/3.5 text-fg-faint pointer-coarse:hidden';

export default function AccountMenu({ display = 'full', side = 'top', align = 'start', className }: Props) {
    const page = usePage<
        SharedProps & {
            appUrl: string;
            locale: string;
            locales: Record<string, string>;
            panelVersion?: string | null;
            workspace?: Workspace;
            extensions?: { nav: { key: string; label: string; path: string }[] } | null;
        }
    >();
    const user = page.props.auth.user;

    const accountSettings: { href: string; external: boolean } = (() => {
        if (page.props.workspace) {
            return {
                href: onWorkspace({ url: workspaceProfile.url(page.props.workspace.slug), method: 'get' }).url,
                external: false,
            };
        }

        const all = page.props.workspaces ?? [];
        const home = all.find((w) => w.pinnedAt !== null) ?? all[0];

        return home
            ? {
                  href: `${home.url.replace(/\/$/, '')}/settings/profile`,
                  external: true,
              }
            : { href: edit.url(), external: false };
    })();
    const support = page.props.extensions?.nav.find((item) => item.key === 'support') ?? null;
    const docs = docsUrl(page.props.docsUrl);
    const feedback = page.props.feedbackUrl ? `${page.props.feedbackUrl.replace(/\/$/, '')}/` : null;

    const { appearance, updateAppearance } = useAppearance();
    const whatsNew = useWhatsNew();
    const assistant = useAssistant();
    const openAssistant = useRef(false);

    const themes = [
        { value: 'light', label: trans('Light') },
        { value: 'dark', label: trans('Dark') },
        { value: 'system', label: trans('System') },
    ] as const satisfies { value: Appearance; label: string }[];
    const themeLabel = themes.find((theme) => theme.value === appearance)?.label ?? trans('System');

    const version = (() => {
        const v = page.props.panelVersion;

        return v ? (/^\d/.test(v) ? `v${v}` : v) : null;
    })();

    const role = (() => {
        const key = page.props.workspace ? page.props.workspaceAccess?.role : null;

        return key ? trans(ROLES[key] ?? key) : null;
    })();

    const upgrade = (() => {
        const workspace = page.props.workspace;
        const link = page.props.upgrade;
        const canManage = page.props.workspaceAccess?.permissions.includes('manage-billing') ?? false;

        if (!workspace || !link || !canManage || workspace.billing.selfHosted) {
            return null;
        }

        const { onTrial, plan, planLabel } = workspace.billing;

        if (onTrial && planLabel) {
            return {
                label: trans('Upgrade to :plan', { plan: planLabel }),
                href: link.href,
                highlight: true,
            };
        }

        if (plan === null) {
            return {
                label: trans('Pick a plan'),
                href: link.href,
                highlight: true,
            };
        }

        return { label: trans('Billing'), href: link.href, highlight: false };
    })();

    const unread = whatsNew.unread;
    const accountLabel = trans('Account menu for :name', { name: String(user.name) });

    return (
        <Menu.Root>
            {display === 'sidebar' ? (
                <Menu.Trigger asChild>
                    <button
                        type="button"
                        className={cn(
                            'group flex w-full min-w-0 cursor-pointer items-center gap-2 px-3.5 py-3 text-left font-ui transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-surface-raised',
                            className,
                        )}
                        aria-label={accountLabel}
                        data-test="workspace-user-menu"
                    >
                        <span className="relative shrink-0">
                            <DashAvatar src={user.avatar} name={user.name} size={28} />
                            {unread ? (
                                <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-(--ds-blue) ring-2 ring-surface-sidebar">
                                    <span className="sr-only">{trans('Something new in What’s new')}</span>
                                </span>
                            ) : null}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col text-[13px]/4 font-medium">
                            <span className="truncate tracking-[-0.01em] text-fg-primary">{user.name}</span>
                            <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">{user.email}</span>
                        </span>
                        <FilledIcon name="chevrons-up-down" className="text-fg-muted transition-colors group-hover:text-fg-tertiary group-data-[state=open]:text-fg-tertiary" />
                    </button>
                </Menu.Trigger>
            ) : (
                <Menu.Trigger asChild>
                    <button
                        type="button"
                        className={cn(
                            'flex cursor-pointer items-center gap-2 rounded-[10px] text-left hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-(--ds-hover)',
                            display === 'full' ? 'min-h-14 w-full px-1.5 py-2' : 'size-10 shrink-0 justify-center',
                            className,
                        )}
                        aria-label={display === 'avatar' ? accountLabel : undefined}
                        data-test="workspace-user-menu"
                    >
                        <span className="relative shrink-0">
                            <DashAvatar src={user.avatar} name={user.name} size={32} />
                            {unread ? (
                                <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-(--ds-blue) ring-2 ring-(--ds-frame)">
                                    <span className="sr-only">{trans('Something new in What’s new')}</span>
                                </span>
                            ) : null}
                        </span>
                        {display === 'full' ? (
                            <span className="flex min-w-0 flex-col gap-0.5 text-xs/4">
                                <span className="truncate font-medium text-(--ds-text)">{user.name}</span>
                                <span className="truncate text-(--ds-text-secondary)">{user.email}</span>
                            </span>
                        ) : null}
                    </button>
                </Menu.Trigger>
            )}

            <Menu.Portal>
                <Menu.Content
                    className={content}
                    side={side}
                    align={align}
                    sideOffset={6}
                    alignOffset={display === 'sidebar' ? 8 : 0}
                    collisionPadding={8}
                    onCloseAutoFocus={(event) => {
                        if (!openAssistant.current) return;
                        openAssistant.current = false;
                        event.preventDefault();
                        assistant.setOpen(true);
                    }}
                >
                    <div className="flex items-center gap-2 px-3.5 py-3">
                        <span className="flex h-3.5 w-[12.39px] shrink-0 text-fg-primary [&>svg]:size-full" aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                        <span className="text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{page.props.name}</span>
                        <span className="flex-1" />
                        {version ? <span className="max-w-28 truncate font-ui text-[12px]/4 tracking-[-0.005em] text-fg-faint">{version}</span> : null}
                    </div>

                    <div className="-mx-[0.5px] flex flex-col rounded-t-[12px] border-[0.5px] border-edge-strong bg-surface-main p-1.5">
                        <Menu.Item asChild>
                            {accountSettings.external ? (
                                <a href={accountSettings.href} className={row}>
                                    <FilledIcon name="user-fill" className={icon} />
                                    <span className="min-w-0 flex-1 truncate">{trans('Account settings')}</span>
                                </a>
                            ) : (
                                <Link href={accountSettings.href} prefetch className={row}>
                                    <FilledIcon name="user-fill" className={icon} />
                                    <span className="min-w-0 flex-1 truncate">{trans('Account settings')}</span>
                                </Link>
                            )}
                        </Menu.Item>

                        <Menu.Sub>
                            <Menu.SubTrigger className={row}>
                                <span className={icon} aria-hidden="true" dangerouslySetInnerHTML={{ __html: moonFill }} />
                                <span className="min-w-0 flex-1 truncate">{trans('Theme')}</span>
                                <span className={value}>{themeLabel}</span>
                                <FilledIcon name="chevron-right" size={14} className="text-fg-faint" />
                            </Menu.SubTrigger>
                            <Menu.Portal>
                                <Menu.SubContent className={subContent} sideOffset={6}>
                                    {themes.map((theme) => (
                                        <Menu.Item key={theme.value} className={subRow} onSelect={() => updateAppearance(theme.value)}>
                                            <span className="flex-1">{theme.label}</span>
                                            {appearance === theme.value ? <FilledIcon name="check" size={14} className="text-fg-primary" /> : null}
                                        </Menu.Item>
                                    ))}
                                </Menu.SubContent>
                            </Menu.Portal>
                        </Menu.Sub>

                        <Menu.Sub>
                            <Menu.SubTrigger className={row}>
                                <FilledIcon name="globe-fill" className={icon} />
                                <span className="min-w-0 flex-1 truncate">{trans('Language')}</span>
                                <span className={value}>{page.props.locales?.[page.props.locale]}</span>
                                <FilledIcon name="chevron-right" size={14} className="text-fg-faint" />
                            </Menu.SubTrigger>
                            <Menu.Portal>
                                <Menu.SubContent className={subContent} sideOffset={6}>
                                    {Object.entries(page.props.locales ?? {}).map(([code, name]) => (
                                        <Menu.Item
                                            key={code}
                                            className={subRow}
                                            onSelect={() => {
                                                if (page.props.locale !== code) changeLocale(code);
                                            }}
                                        >
                                            <img src={flagUrl(code)} alt="" className="h-2.5 w-3.75 shrink-0 rounded-[2px] object-cover" />
                                            <span className="flex-1">{name}</span>
                                            {page.props.locale === code ? <FilledIcon name="check" size={14} className="text-fg-primary" /> : null}
                                        </Menu.Item>
                                    ))}
                                </Menu.SubContent>
                            </Menu.Portal>
                        </Menu.Sub>

                        <Menu.Sub>
                            <Menu.SubTrigger className={row}>
                                <FilledIcon name="help-fill" className={icon} />
                                <span className="min-w-0 flex-1 truncate">{trans('Help')}</span>
                                {unread ? <span className="size-1.5 shrink-0 rounded-full bg-(--ds-blue)" aria-label={trans('New updates')} /> : null}
                                <FilledIcon name="chevron-right" size={14} className="text-fg-faint" />
                            </Menu.SubTrigger>
                            <Menu.Portal>
                                <Menu.SubContent className={subContent} sideOffset={6}>
                                    {page.props.workspace ? (
                                        <Menu.Item
                                            className={subRow}
                                            onSelect={() => {
                                                if (assistant.open) assistant.setOpen(false);
                                                else openAssistant.current = true;
                                            }}
                                        >
                                            <span className="flex-1">{trans('Ask AI')}</span>
                                            <kbd className={shortcut}>⌘J</kbd>
                                        </Menu.Item>
                                    ) : null}
                                    <Menu.Item className={subRow} onSelect={() => whatsNew.show()}>
                                        <span className="flex-1">{trans('What’s new')}</span>
                                        {unread ? <span className="rounded-full bg-(--ds-blue) px-1.5 text-[10.5px]/4 font-semibold text-white tabular-nums">{unread > 9 ? '9+' : unread}</span> : null}
                                    </Menu.Item>
                                    {page.props.workspace && support ? (
                                        <Menu.Item asChild>
                                            <Link href={support.path} className={subRow}>
                                                <span className="flex-1">{support.label}</span>
                                            </Link>
                                        </Menu.Item>
                                    ) : null}
                                    <Menu.Item asChild>
                                        <a href={docs} target="_blank" rel="noopener" className={subRow}>
                                            <span className="flex-1">{trans('Docs')}</span>
                                            <FilledIcon name="open-fill" size={14} className="text-fg-faint" />
                                        </a>
                                    </Menu.Item>
                                    {feedback ? (
                                        <Menu.Item asChild>
                                            <a href={feedback} target="_blank" rel="noopener" className={subRow}>
                                                <span className="flex-1">{trans('Feedback')}</span>
                                                <FilledIcon name="open-fill" size={14} className="text-fg-faint" />
                                            </a>
                                        </Menu.Item>
                                    ) : null}
                                </Menu.SubContent>
                            </Menu.Portal>
                        </Menu.Sub>

                        {upgrade ? (
                            <Menu.Item asChild>
                                <Link href={upgrade.href} className={row}>
                                    {upgrade.highlight ? (
                                        <span className="flex size-4 shrink-0 text-[#99a8ff] [&>svg]:size-full" aria-hidden="true" dangerouslySetInnerHTML={{ __html: proFill }} />
                                    ) : (
                                        <FilledIcon name="setup-fill" className={icon} />
                                    )}
                                    <span className="min-w-0 flex-1 truncate">{upgrade.label}</span>
                                </Link>
                            </Menu.Item>
                        ) : null}

                        <div className="px-2.5 py-[5px]" role="separator">
                            <div className="h-[0.5px] bg-edge-field" />
                        </div>

                        <Menu.Item asChild>
                            <Link href={logout.url()} method="post" as="button" className={row} data-test="logout-button" onClick={() => router.flushAll()}>
                                <span className={icon} aria-hidden="true" dangerouslySetInnerHTML={{ __html: logoutFill }} />
                                <span className="min-w-0 flex-1 truncate">{trans('Log out')}</span>
                            </Link>
                        </Menu.Item>
                    </div>

                    <div className="flex min-w-0 flex-col gap-0.5 px-3.5 pt-3 pb-[13px]">
                        <p className="truncate text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{user.name}</p>
                        <p className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">
                            {role ? (
                                <>
                                    <span className="text-[#87a3ff]">{role}</span>
                                    <span className="text-fg-faint">{' · '}</span>
                                </>
                            ) : null}
                            {user.email}
                        </p>
                    </div>
                </Menu.Content>
            </Menu.Portal>
        </Menu.Root>
    );
}
