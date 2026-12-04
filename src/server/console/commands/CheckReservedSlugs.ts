/** app/Console/Commands/CheckReservedSlugs.php: `workspaces:reserved-slugs`. */
import { Command, type CommandContext } from '@/server/console/Command';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceSlugs } from '@/server/support/WorkspaceSlugs';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';

export const signature = 'workspaces:reserved-slugs';

export const description = 'List workspaces whose slug is a reserved word, so their dashboard address would clash with a panel page';

export async function handle(cmd: CommandContext): Promise<number> {
    const clashing = await Workspace.query().whereIn('slug', [...WorkspaceSlugs.RESERVED]).orderBy('slug').select('id', 'name', 'slug').get();
    if (clashing.length === 0) {
        cmd.info('No workspace uses a reserved slug.');
        return Command.SUCCESS;
    }

    cmd.error(`These workspaces can’t open at ${Dashboard.host()}/<slug> until their slug changes:`);
    cmd.table(
        ['ID', 'Slug', 'Name'],
        clashing.map((workspace) => [workspace.id, workspace.slug, workspace.name]),
    );

    return Command.FAILURE;
}
