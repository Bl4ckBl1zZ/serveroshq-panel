/** resources/js/components/machines/server/MachineServerActions.vue */
import { useImperativeHandle, useState } from 'react';
import type { Ref } from 'react';
import type { MachineCloudServer } from '@/ui/components/integrations/integrations';
import DeleteServerDialog from '@/ui/components/machines/server/DeleteServerDialog';
import PowerDialog from '@/ui/components/machines/server/PowerDialog';
import ResizeDialog from '@/ui/components/machines/server/ResizeDialog';
import SnapshotsDialog from '@/ui/components/machines/server/SnapshotsDialog';

export type ServerAction = 'resize' | 'snapshots' | 'reboot' | 'power_cycle' | 'delete';

/** What `defineExpose({ open })` gave the parent. */
export type MachineServerActionsHandle = { open(action: ServerAction): void };

type Props = {
    machine: { id: number; name: string };
    cloud: MachineCloudServer;
    ref?: Ref<MachineServerActionsHandle | null>;
};

export default function MachineServerActions({ machine, cloud, ref }: Props) {
    const [resizeOpen, setResizeOpen] = useState(false);
    const [snapshotsOpen, setSnapshotsOpen] = useState(false);
    const [powerOpen, setPowerOpen] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [powerKind, setPowerKind] = useState<'reboot' | 'power_cycle'>('reboot');

    useImperativeHandle(
        ref,
        () => ({
            open(action: ServerAction): void {
                if (action === 'resize') setResizeOpen(true);
                if (action === 'snapshots') setSnapshotsOpen(true);
                if (action === 'delete') setDeleteOpen(true);
                if (action === 'reboot' || action === 'power_cycle') {
                    setPowerKind(action);
                    setPowerOpen(true);
                }
            },
        }),
        [],
    );

    return (
        <>
            {cloud.can.includes('resize') ? <ResizeDialog open={resizeOpen} onOpenChange={setResizeOpen} machine={machine} cloud={cloud} /> : null}
            {cloud.can.includes('snapshots') ? <SnapshotsDialog open={snapshotsOpen} onOpenChange={setSnapshotsOpen} machine={machine} cloud={cloud} /> : null}
            {cloud.can.includes('power') ? <PowerDialog open={powerOpen} onOpenChange={setPowerOpen} machine={machine} cloud={cloud} kind={powerKind} /> : null}
            {cloud.can.includes('delete_servers') ? <DeleteServerDialog open={deleteOpen} onOpenChange={setDeleteOpen} machine={machine} cloud={cloud} /> : null}
        </>
    );
}
