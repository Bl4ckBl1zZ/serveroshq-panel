/** resources/js/components/install/CheckRow.vue */
import type { ReactNode } from 'react';
import StatusIcon from './StatusIcon';
import type { Status } from './types';

export default function CheckRow({ status, children }: { status: Status; children?: ReactNode }) {
    return (
        <li className="flex gap-3 border-t-[0.5px] border-edge-tray-panel py-[11px] text-[13px]/5">
            <StatusIcon status={status} className="mt-0.5" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">{children}</div>
        </li>
    );
}
