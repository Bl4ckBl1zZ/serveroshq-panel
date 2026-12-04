/** workspace/MachineShow (kept apart from registry/workspace.ts while two ports run at once). */
import type { PageLoaders } from './types';

export const machineShowPages: PageLoaders = {
    'workspace/MachineShow': () => import('../workspace/MachineShow'),
    // ui-machine-panels
    'workspace/MachineSettings': () => import('../workspace/MachineSettings'),
    'workspace/SshAccessApproval': () => import('../workspace/SshAccessApproval'),
};
