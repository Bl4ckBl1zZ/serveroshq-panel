/**
 * The header's Railway actions on a service imported from Railway: Redeploy, and a menu with the
 * rest and the service in Railway's dashboard. People who can't change it get only the link.
 */
import { LoaderCircle } from 'lucide-react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import type { RailwayOverview } from '@/ui/components/externalServices/railway';
import type { RailwayBusy } from '@/ui/components/externalServices/useRailwayActions';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';

type Props = {
    overview: RailwayOverview;
    /** False while the account's token is failing. */
    writable: boolean;
    busy: RailwayBusy;
    onRun: (action: 'restart' | 'redeploy' | 'deploy_latest') => void;
    onStop: () => void;
    onResize: () => void;
};

export default function RailwayHeaderActions({ overview, writable, busy, onRun, onStop, onResize }: Props) {
    if (!overview.can.manage) {
        return <DashButton icon="open-fill" label={trans('Open in Railway')} href={overview.dashboard} external />;
    }

    const off = !writable || busy !== null;

    return (
        <>
            <DashButton label={trans('Redeploy')} loading={busy === 'redeploy'} disabled={off} onClick={() => onRun('redeploy')} />
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <DashButton aria-label={trans('More Railway actions')} title={trans('More Railway actions')} aria-busy={busy === 'restart' || busy === 'deploy_latest' || undefined}>
                        {busy === 'restart' || busy === 'deploy_latest' ? <LoaderCircle className="animate-spin" strokeWidth={1.4} aria-hidden="true" /> : <BrandLogo name="railway" size={14} />}
                        {trans('Railway')}
                        <span className="flex text-fg-muted" aria-hidden="true">
                            <FilledIcon name="chevron-down" size={12} />
                        </span>
                    </DashButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="ds-modal min-w-56 font-ui" align="end">
                    <DropdownMenuItem disabled={off} onSelect={() => onRun('restart')}>
                        <FilledIcon name="history" />
                        {trans('Restart')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={off} onSelect={() => onRun('deploy_latest')}>
                        <FilledIcon name="branch" />
                        {trans('Deploy the latest commit')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={off} onSelect={onResize}>
                        <FilledIcon name="sliders" />
                        {trans('Change size…')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={off} className="text-status-down!" onSelect={onStop}>
                        <FilledIcon name="box" />
                        {trans('Stop…')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild>
                        <a href={overview.dashboard} target="_blank" rel="noopener noreferrer">
                            <FilledIcon name="open-fill" />
                            {trans('Open in Railway')}
                        </a>
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </>
    );
}