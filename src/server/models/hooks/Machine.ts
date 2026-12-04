/** Machine hooks that call into domain code (loaded lazily: that code imports the models). */
import type { Machine } from '../Machine';

/** Machine deleting: app(AppNodes::class)->machineLeaving($machine, null, deleting: true). */
export async function machineLeaving(machine: Machine): Promise<void> {
    const { AppNodes } = await import('@/server/support/Deploys/AppNodes');
    await new AppNodes().machineLeaving(machine, null, true);
}
