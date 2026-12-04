/** resources/js/components/home/MachineConnector.vue */
import { useImperativeHandle, useRef } from 'react';
import type { Ref } from 'react';
import ConnectMachineButton from '@/ui/components/workspace/ConnectMachineButton';

export type MachineConnectorHandle = { open: () => void };

/**
 * A hidden "Connect a machine" button, so a page can open its dialog from
 * anywhere (defineExpose({ open }) is the ref handle). The Vue tabindex and
 * aria-hidden on the button are moot under display: none.
 */
export default function MachineConnector({ ref }: { ref?: Ref<MachineConnectorHandle> }) {
    const host = useRef<HTMLSpanElement>(null);

    useImperativeHandle(ref, () => ({
        open: () => {
            host.current?.querySelector<HTMLElement>('button, a')?.click();
        },
    }));

    return (
        <span ref={host} className="contents">
            <ConnectMachineButton className="hidden!" />
        </span>
    );
}
