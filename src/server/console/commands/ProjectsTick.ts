/** app/Console/Commands/ProjectsTick.php: `projects:tick`, every minute (routes/console.php). */
import { Command, type CommandContext } from '@/server/console/Command';
import { now } from '@/server/laravel/clock';
import type { Project } from '@/server/models/Project';
import { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Environments } from '@/server/support/Projects/Environments';
import { ProjectData } from '@/server/support/Projects/ProjectData';

export const signature = 'projects:tick';

export const description = 'Start waiting data copies and refresh environments on their schedule';

export async function handle(_cmd: CommandContext): Promise<number> {
    await ProjectData.make().tick(now());

    const environments = Environments.make();
    for (const environment of await ProjectEnvironment.query().whereNotNull('removing_at').get()) {
        const project = await environment.related<Project>('project');
        const owner = await (await project.related<Workspace>('workspace')).related<User | null>('owner');
        if (owner !== null) {
            await environments.continueRemoving(environment, owner);
        }
    }

    return Command.SUCCESS;
}
