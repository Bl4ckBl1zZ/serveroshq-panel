/** App\Mcp\Tools\Machine\ListSetupProfiles (app/Mcp/Tools/Machine/ListSetupProfiles.php). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { extensions } from '@/server/support/Extensions/Extensions';
import { Tool, type ToolResult } from '../../Tool';

export class ListSetupProfiles extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\ListSetupProfiles';

    name(): string {
        return 'list_setup_profiles';
    }

    title(): string {
        return 'List setup profiles';
    }

    description(): string {
        return 'Lists the setup profiles this panel has: things a new cloud server can install on its first start, after ServerOS. Each has its key, label, description and the fields it takes (name, description, required). Give one to create_cloud_server as setup. The list is empty when the panel has none.';
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMachines;
    }

    async handle(): Promise<ToolResult> {
        return { profiles: [...extensions().setupProfiles().values()].map((profile) => profile.toArray()) };
    }
}
