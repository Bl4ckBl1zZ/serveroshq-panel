/** App\Mcp\Tools\ExternalService\CreateExternalService (create_external_service). */
import { ExternalService } from "@/server/models/ExternalService";
import { ExternalServices } from "@/server/support/ExternalServices/ExternalServices";
import type { McpContext } from "../../McpContext";
import { Schema, type JsonSchema } from "../../Schema";
import { Scopes } from "../../Scopes";
import { Tool } from "../../Tool";
import { ExternalServiceRefs } from "./ExternalServiceRefs";

export class CreateExternalService extends Tool {
    static override phpClass =
        "App\\Mcp\\Tools\\ExternalService\\CreateExternalService";

    name(): string {
        return "create_external_service";
    }

    title(): string {
        return "Add an external service";
    }

    description(): string {
        return "Adds an external service: something the workspace’s apps use that doesn’t run on its machines. A name (unique in the workspace, up to 80 characters) and a kind; a provider, logo, address and notes are optional. ServerOS doesn’t connect to it. Use link_external_service to say which services use it.";
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                name: Schema.string("Its name, like Main database.", null, 80),
                ...ExternalServiceRefs.fields(),
            },
            ["name", "kind"],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(
        context: McpContext,
        args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
        const data = ExternalServices.attributes(
            await this.validate(
                args,
                ExternalServices.rules(context.workspace) as never,
                ExternalServices.messages(),
            ),
        );
        const service = new ExternalService(data);
        service.workspace_id = context.workspace.id;
        service.created_by = context.user.id;
        await service.save();
        await context.record("external_service.add", service.name, null, {
            kind: service.kind,
        });

        return {
            externalService: ExternalServiceRefs.present(
                await ExternalServices.detail(service),
            ),
        };
    }
}
