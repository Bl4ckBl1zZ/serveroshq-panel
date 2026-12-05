/** A new service group from the workspace's services list: pick the machine, then what goes in it. */
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import type { WorkspaceService } from '@/ui/components/machines/serviceFilters';
import type { ServiceGroup } from '@/ui/components/machines/ServicesTable';
import { serviceGroupItems } from '@/ui/components/services/groupDialogItems';
import { groupParents, groupPath } from '@/ui/components/services/groupTree';
import { SelectMenu } from '@/ui/components/ui/select';
import GroupDialog from '@/ui/components/workspace/GroupDialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import serviceGroupsRoutes from '@/ui/routes/workspace/service-groups';

const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';

export default function NewServiceGroupDialog({
    workspaceSlug,
    machines,
    services,
    groups,
    initialMachine,
    open,
    onOpenChange,
}: {
    workspaceSlug: string;
    /** The machines a group can go on. */
    machines: { id: number; name: string }[];
    services: WorkspaceService[];
    groups: (ServiceGroup & { machineId: number })[];
    initialMachine: number | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const [machineId, setMachineId] = useState<number | null>(null);
    const [parent, setParent] = useState<number | null>(null);
    const [saving, setSaving] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});

    useWatch(open, (isOpen) => {
        if (!isOpen) return;
        setMachineId(machines.some((m) => m.id === initialMachine) ? initialMachine : (machines[0]?.id ?? null));
        setParent(null);
        setErrors({});
    });

    const machineGroups = groups.filter((group) => group.machineId === machineId);
    const items = serviceGroupItems(
        services.filter((service) => service.machine.id === machineId),
        machineGroups,
    );

    const parents = groupParents(machineGroups);
    const parentOptions = [
        { value: 0, label: trans('Top level') },
        ...machineGroups.map((group) => ({ value: group.id, label: groupPath(machineGroups, parents, group.id) })).sort((a, b) => a.label.localeCompare(b.label)),
    ];

    function chooseMachine(id: number): void {
        setMachineId(id);
        setParent(null);
        setErrors({});
    }

    function save({ name, ids }: { name: string; ids: string[] }): void {
        if (machineId === null) return;
        const machineName = machines.find((m) => m.id === machineId)?.name ?? '';

        router.post(
            onWorkspace(serviceGroupsRoutes.store({ workspace: workspaceSlug, machine: machineId })).url,
            { name, services: ids, parent },
            {
                preserveScroll: true,
                preserveState: true,
                onStart: () => setSaving(true),
                onFinish: () => setSaving(false),
                onError: (bag: Record<string, string>) => setErrors(bag),
                onSuccess: () => {
                    onOpenChange(false);
                    toast.success(trans('Made the :name group on :machine.', { name, machine: machineName }));
                },
            },
        );
    }

    return (
        <GroupDialog<string>
            open={open}
            onOpenChange={onOpenChange}
            noun="service"
            items={items}
            processing={saving}
            errors={errors}
            onSave={save}
            extra={
                <>
                    <div className="flex flex-col gap-1.5">
                        <span className={labelClass}>{trans('Machine')}</span>
                        <SelectMenu<number>
                            value={machineId ?? ''}
                            options={machines.map((machine) => ({ value: machine.id, label: machine.name }))}
                            className="ds-raised-button h-9 w-full text-[13px]"
                            aria-label={trans('Machine')}
                            onValueChange={chooseMachine}
                        />
                        <p className="text-xs/4 text-(--ds-text-faint)">{trans('A group holds services from one machine.')}</p>
                    </div>
                    {machineGroups.length ? (
                        <div className="flex flex-col gap-1.5">
                            <span className={labelClass}>{trans('Inside')}</span>
                            <SelectMenu<number>
                                value={parent ?? 0}
                                options={parentOptions}
                                className="ds-raised-button h-9 w-full text-[13px]"
                                aria-label={trans('Inside')}
                                onValueChange={(value) => setParent(value || null)}
                            />
                            <InputError message={errors.parent} />
                        </div>
                    ) : null}
                </>
            }
        />
    );
}
