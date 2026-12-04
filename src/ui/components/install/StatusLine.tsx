/** resources/js/components/install/StatusLine.vue */
import type { ReactNode } from 'react';
import StatusIcon from './StatusIcon';
import type { Status } from './types';

export default function StatusLine({ status, children }: { status: Status; children?: ReactNode }) {
    return (
        <div className="flex gap-3 text-[13px]/5">
            <StatusIcon status={status} className="mt-0.5" />
            <div className="min-w-0 flex-1 break-words">{children}</div>
        </div>
    );
}
