/** resources/js/components/machines/MachinesTable.vue */
import { Fragment, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import MachineGroupRow from '@/ui/components/machines/MachineGroupRow';
import MachineRow from '@/ui/components/machines/MachineRow';
import { columnLabels } from '@/ui/components/machines/machines';
import type { Machine, MachineColumns } from '@/ui/components/machines/machines';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export type MachineGroup = { id: number; name: string };

type Props = {
    machines: Machine[];
    columns: MachineColumns;
    interactive?: boolean;
    dashboard?: boolean;
    deletable?: boolean;
    canManage?: boolean;
    filtering?: boolean;
    groupBy?: ((machine: Machine) => string | null) | null;
    /** v-model:selected: machine ids, or names for demo rows without an id. */
    selected?: (number | string)[];
    onSelectedChange?: (selected: (number | string)[]) => void;
    onView?: (machine: Machine) => void;
    onDetails?: (machine: Machine) => void;
    onDelete?: (machine: Machine) => void;
    onEditGroup?: (group: MachineGroup) => void;
    onDeleteGroup?: (group: MachineGroup) => void;
    /** The #empty slot. */
    empty?: ReactNode;
};

function hash(text: string): number {
    let h = 0;
    for (const char of text) h = (h * 31 + char.charCodeAt(0)) % 2_000_000_000;

    return h;
}

const storageKey = 'serveros:open-machine-groups';

function readOpen(): Set<number> {
    try {
        return new Set(JSON.parse(localStorage.getItem(storageKey) ?? '[]'));
    } catch {
        return new Set();
    }
}

export default function MachinesTable({
    machines,
    columns,
    interactive = false,
    dashboard = false,
    deletable = false,
    canManage = false,
    filtering = false,
    groupBy = null,
    selected = [],
    onSelectedChange,
    onView,
    onDetails,
    onDelete,
    onEditGroup,
    onDeleteGroup,
    empty,
}: Props) {
    const fieldGroups = (() => {
        if (!groupBy) return null;
        const byValue = new Map<string, Machine[]>();
        for (const machine of machines) {
            const value = groupBy(machine);
            if (value) byValue.set(value, [...(byValue.get(value) ?? []), machine]);
        }

        return [...byValue.entries()]
            .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
            .map(([name, grouped]) => ({
                group: { id: -(hash(name) + 1), name },
                machines: grouped,
            }));
    })();

    const groupRows = fieldGroups ?? [];

    const loose = groupBy ? machines.filter((m) => !groupBy(m)) : machines;

    // The open groups live in localStorage, so they are read once the page is in the browser.
    const [open, setOpen] = useState<Set<number>>(() => new Set());
    useEffect(() => {
        const timer = setTimeout(() => setOpen(readOpen()), 0);
        return () => clearTimeout(timer);
    }, []);

    function isOpen(row: { group: MachineGroup; machines: Machine[] }): boolean {
        return open.has(row.group.id) || (filtering && row.machines.length > 0);
    }

    function toggleGroup(id: number): void {
        const next = new Set(open);

        if (next.has(id)) {
            next.delete(id);
        } else {
            next.add(id);
        }

        setOpen(next);
        try {
            localStorage.setItem(storageKey, JSON.stringify([...next]));
        } catch {}
    }

    function toggle(key: number | string): void {
        onSelectedChange?.(selected.includes(key) ? selected.filter((selectedKey) => selectedKey !== key) : [...selected, key]);
    }

    function row(machine: Machine, nested: boolean) {
        const key = machine.id ?? machine.name;

        return (
            <MachineRow
                key={key}
                machine={machine}
                columns={columns}
                interactive={interactive}
                dashboard={dashboard}
                deletable={deletable}
                selected={selected.includes(key)}
                nested={nested}
                onToggle={() => toggle(key)}
                onView={() => onView?.(machine)}
                onDetails={() => onDetails?.(machine)}
                onDelete={() => onDelete?.(machine)}
            />
        );
    }

    return (
        <div className={cn('shrink-0 overflow-x-auto', dashboard ? 'ds-tile' : 'rounded-xl border border-[#2A2A28] bg-[#131312]')} role="table" aria-label={trans('Machines')}>
            <div className="flex w-full flex-col sm:min-w-max">
                <div
                    className={cn(
                        'flex h-9.5 items-center border-b px-4 font-ui text-xs/4 font-medium',
                        dashboard ? 'ds-tile-head border-(--ds-divider) text-(--ds-text-muted)' : 'border-[#2A2A28] bg-[#151514] text-[#8F8E89]',
                    )}
                    role="row"
                >
                    {(Object.keys(columnLabels) as (keyof typeof columnLabels)[]).map((key) => (
                        <span key={key} className={columns[key]} role="columnheader">
                            {columnLabels[key]}
                        </span>
                    ))}
                    <span className={columns.actions} role="columnheader">
                        <span className="sr-only">{trans('Actions')}</span>
                    </span>
                </div>

                {groupRows.map((groupRow) => (
                    <Fragment key={`group-${groupRow.group.id}`}>
                        <MachineGroupRow
                            name={groupRow.group.name}
                            machines={groupRow.machines}
                            columns={columns}
                            expanded={isOpen(groupRow)}
                            canManage={canManage && groupRow.group.id > 0}
                            panelId={`machine-group-${groupRow.group.id}`}
                            onToggle={() => toggleGroup(groupRow.group.id)}
                            onEdit={() => onEditGroup?.(groupRow.group)}
                            onDelete={() => onDeleteGroup?.(groupRow.group)}
                        />
                        {isOpen(groupRow) ? (
                            <div id={`machine-group-${groupRow.group.id}`} className="border-b border-(--ds-divider) bg-(--ds-subtle)/40" role="rowgroup">
                                {groupRow.machines.map((machine) => row(machine, true))}
                                {groupRow.machines.length === 0 ? (
                                    <p className="flex h-11 items-center pl-17 font-ui text-[13px]/4 text-(--ds-text-muted)">{' ' + trans('No machines in this group yet.') + ' '}</p>
                                ) : null}
                            </div>
                        ) : null}
                    </Fragment>
                ))}

                {loose.map((machine) => row(machine, false))}

                {machines.length === 0 && groupRows.length === 0 ? (
                    <div className={cn('flex h-26 items-center justify-center px-4 font-ui text-[13px]/4', dashboard ? 'text-(--ds-text-muted)' : 'text-[#8F8E89]')} role="row">
                        <span role="cell">{empty ?? trans('No machines found.')}</span>
                    </div>
                ) : null}
            </div>
        </div>
    );
}
