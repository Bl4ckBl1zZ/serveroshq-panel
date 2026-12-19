/** resources/js/components/integrations/IntegrationRow.vue */
import DashButton from '@/ui/components/dash/DashButton';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import IntegrationLogo from '@/ui/components/integrations/IntegrationLogo';
import type { Integration } from '@/ui/components/integrations/integrations';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export default function IntegrationRow({ integration, onAct }: { integration: Integration; onAct?: (integration: Integration) => void }) {
    const action = integration.action;

    return (
        <li className="flex min-w-0 items-center gap-3.5 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
            <IntegrationLogo logo={integration.logo} initials={integration.initials} />
            <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[13px]/[18px] font-medium text-fg-primary">{integration.name}</span>
                    {integration.connected ? <StatusBadge status={integration.attention ? 'down' : 'live'} label={integration.attention ? trans('Needs attention') : trans('Connected')} /> : null}
                </div>
                <p className="text-[12px]/[17px] text-fg-muted">{integration.description}</p>
                {integration.note ? <p className="text-[12px]/[17px] text-fg-tertiary">{integration.note}</p> : null}
            </div>
            <ul className="flex w-[196px] shrink-0 flex-wrap items-start gap-1 max-md:hidden" aria-label={trans('Works with')}>
                {integration.tags.map((tag) => (
                    <li
                        key={tag}
                        className="rounded-[5px] border-[0.5px] border-[#dcdcdc] bg-[#f2f2f2] px-[7px] py-0.5 text-[11px]/4 whitespace-nowrap text-fg-secondary dark:border-[#383838] dark:bg-surface-badge"
                    >
                        {tag}
                    </li>
                ))}
            </ul>
            <div className="flex w-[92px] shrink-0 justify-end max-sm:w-auto">
                {action ? (
                    action.accounts?.length ? (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <DashButton label={action.label} aria-label={`${action.label} ${integration.name}`} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="end">
                                {action.accounts.map((account) => (
                                    <DropdownMenuItem key={account.id} asChild>
                                        <Link href={workspacePath(account.href)}>
                                            <IntegrationLogo logo={integration.logo} small />
                                            {account.label}
                                        </Link>
                                    </DropdownMenuItem>
                                ))}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => onAct?.(integration)}>
                                    <FilledIcon name="plus-fill" />
                                    {trans('Connect another')}
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    ) : action.href && !action.unavailable ? (
                        <DashButton href={workspacePath(action.href)} label={action.label} aria-label={`${action.label} ${integration.name}`} />
                    ) : (
                        <DashButton label={action.label} aria-label={`${action.label} ${integration.name}`} aria-haspopup="dialog" onClick={() => onAct?.(integration)} />
                    )
                ) : null}
            </div>
        </li>
    );
}
