/** resources/js/components/machines/serviceFilters.ts */
import { trans } from '@/ui/lib/i18n';
import { translated } from '@/ui/lib/translated';
import { passes } from '@/ui/components/machines/serviceFormat';
import type { ServiceSortKey } from '@/ui/components/machines/serviceSort';
import type {
    Service,
    ServiceFilter,
    ServiceStat,
} from '@/ui/components/machines/serviceFormat';

export type StatusFilter = ServiceFilter;

export type WorkspaceService = Service & {
    machine: { id: number; name: string };
    stat: ServiceStat | null;
};

export function statusTabs(
    services: Service[],
): { value: StatusFilter; label: string; count: number }[] {
    return (
        [
            ['all', trans('All')],
            ['managed', trans('Managed')],
            ['running', trans('Running')],
            ['stopped', trans('Stopped')],
            ['problems', trans('Problems')],
        ] as const
    ).map(([value, label]) => ({
        value,
        label,
        count: services.filter((s) => passes(s, value)).length,
    }));
}

/** The columns the table can be sorted by, in the order the Sort menu lists them. */
export const serviceSortOptions = translated((): { value: ServiceSortKey; label: string }[] => [
    { value: 'cpu', label: trans('CPU usage') },
    { value: 'memory', label: trans('Memory') },
    { value: 'uptime', label: trans('Uptime') },
    { value: 'name', label: trans('Name') },
    { value: 'status', label: trans('Status') },
    { value: 'ports', label: trans('Ports') },
]);
