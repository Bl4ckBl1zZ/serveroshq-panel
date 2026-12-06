/**
 * A group from the workspace's services list, new or edited: its name, what goes in it
 * (services from any machine and external services), the group it sits inside and its icon.
 */
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import type { ExternalServiceRow } from '@/ui/components/externalServices/externalServices';
import type { WorkspaceService } from '@/ui/components/machines/serviceFilters';
import type { ServiceGroup } from '@/ui/components/machines/ServicesTable';
import { memberRef, serviceRef, workspaceGroupItems } from '@/ui/components/services/groupDialogItems';
import { descendants, groupParents, groupPath } from '@/ui/components/services/groupTree';
import { SelectMenu } from '@/ui/components/ui/select';
import GroupDialog from '@/ui/components/workspace/GroupDialog';
import ImageUploadField from '@/ui/components/workspace/ImageUploadField';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import serviceGroupsRoutes from '@/ui/routes/workspace/service-groups';
import { update as updateGroupIcon } from '@/ui/routes/workspace/service-groups/icon';

const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';

export default function ServiceGroupDialog({
    workspaceSlug,
    services,
    externals,
    groups,
    editing = null,
    initialParent = null,
    open,
    onOpenChange,
}: {
    workspaceSlug: string;
    services: WorkspaceService[];
    externals: ExternalServiceRow[];
    groups: ServiceGroup[];
    /** The group being edited, or null for a new one. */
    editing?: ServiceGroup | null;
    /** Where a new group goes. */
    initialParent?: number | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const [parent, setParent] = useState<number | null>(null);
    const [saving, setSaving] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});

    const parents = groupParents(groups);

    useWatch(open, (isOpen) => {
        if (!isOpen) return;
        setParent(editing ? (parents.get(editing.id) ?? null) : initialParent);
        setErrors({});
    });

    // The group as the props have it now, so a new icon shows at once.
    const current = editing ? (groups.find((group) => group.id === editing.id) ?? editing) : null;
    const items = workspaceGroupItems(services, externals, groups, editing?.id ?? null);
    const listed = new Set(items.map((item) => item.id));
    // An app's container may be listed by its key; the dialog names it by its app.
    const alias = new Map(services.map((service) => [serviceRef(service.machine.id, service.key), memberRef(service)]));
    const members = (editing?.services ?? []).map((member) => alias.get(member) ?? member);

    // Not inside itself, or a group already inside it.
    const blocked = editing ? new Set([editing.id, ...descendants(parents, editing.id)]) : new Set<number>();
    const parentOptions = [
        { value: 0, label: trans('Top level') },
        ...groups
            .filter((group) => !blocked.has(group.id))
            .map((group) => ({ value: group.id, label: groupPath(groups, parents, group.id) }))
            .sort((a, b) => a.label.localeCompare(b.label)),
    ];

    function iconUrl(group: number): string {
        return onWorkspace(updateGroupIcon({ workspace: workspaceSlug, group })).url;
    }

    function save({ name, ids }: { name: string; ids: string[] }): void {
        // What the dialog can't list (a service the latest scan didn't find) stays in the group.
        const kept = members.filter((member) => !listed.has(member));
        const options = {
            preserveScroll: true,
            preserveState: true,
            onStart: () => setSaving(true),
            onFinish: () => setSaving(false),
            onError: (bag: Record<string, string>) => setErrors(bag),
            onSuccess: () => {
                onOpenChange(false);
                if (!editing) toast.success(trans('Made the :name group.', { name }));
            },
        };
        const payload = { name, services: [...ids, ...kept], parent };

        if (editing) {
            router.put(onWorkspace(serviceGroupsRoutes.update({ workspace: workspaceSlug, group: editing.id })).url, payload, options);
        } else {
            router.post(onWorkspace(serviceGroupsRoutes.store({ workspace: workspaceSlug })).url, payload, options);
        }
    }

    function remove(): void {
        if (!editing) return;
        router.delete(onWorkspace(serviceGroupsRoutes.destroy({ workspace: workspaceSlug, group: editing.id })).url, {
            preserveScroll: true,
            preserveState: true,
            onSuccess: () => onOpenChange(false),
        });
    }

    return (
        <GroupDialog<string>
            open={open}
            onOpenChange={onOpenChange}
            noun="service"
            items={items}
            editing={!!editing}
            initialName={editing?.name ?? ''}
            initialSelected={members}
            processing={saving}
            errors={errors}
            onSave={save}
            onDelete={remove}
            extra={
                <>
                    <p className="text-xs/4 text-(--ds-text-faint)">{trans('A group can hold services from any machine, and external services.')}</p>
                    {parentOptions.length > 1 ? (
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
                    {current ? (
                        <ImageUploadField
                            field="icon"
                            maxSize="2 MB"
                            label={trans('Icon')}
                            imageUrl={current.iconUrl ?? null}
                            fallback={current.name.charAt(0).toUpperCase()}
                            uploadUrl={iconUrl(current.id)}
                            removeUrl={iconUrl(current.id)}
                        />
                    ) : null}
                </>
            }
        />
    );
}
