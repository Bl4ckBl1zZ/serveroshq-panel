/** resources/js/composables/useSelfHosted.ts */
import { usePage } from '@/ui/lib/inertia';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import type { Workspace } from '@/ui/types';

export function licenseSettingsPath(): string {
    return workspacePath('/settings/license');
}

/** true on a self-hosted install (Vue returned a computed ref; this is the value). */
export function useSelfHosted(): boolean {
    const page = usePage<{ workspace?: Workspace }>();

    return page.props.workspace?.billing?.selfHosted === true;
}
