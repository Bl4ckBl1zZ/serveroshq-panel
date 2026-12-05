/** App\Mcp\Tools\ExternalService\DeleteExternalService (delete_external_service): once confirmed. */
import { Storage } from "@/server/storage";
import type { McpContext } from "../../McpContext";
import { Schema, type JsonSchema } from "../../Schema";
import { Scopes } from "../../Scopes";
import { Tool } from "../../Tool";
import { ServerWork } from "../Machine/ServerWork";
import { ExternalServiceRefs } from "./ExternalServiceRefs";

export class DeleteExternalService extends Tool {
    static override phpClass =
        "App\\Mcp\\Tools\\ExternalService\\DeleteExternalService";

    name(): string {
        return "delete_external_service";
    }

    title(): string {
        return "Delete an external service";
    }

    description(): string {
        return "Deletes an external service from ServerOS, with its links: it leaves the Services page and every machine readme’s wiring. Nothing changes at the service itself. Ask the person first, then pass confirm set to its name exactly.";
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                external_service: ExternalServiceRefs.schema(),
                confirm: Schema.confirm("the external service’s name"),
            },
            ["external_service", "confirm"],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(
        context: McpContext,
        args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            external_service: ["required"],
            confirm: ["nullable", "string", "max:200"],
        });
        const service = await ExternalServiceRefs.find(
            context,
            data.external_service,
        );
        ServerWork.confirm(data, service.name, "external service");

        if (service.icon_path !== null)
            await Storage.disk("public").delete(service.icon_path);
        await context.record("external_service.remove", service.name);
        await service.delete();

        return { deleted: { id: service.id, name: service.name } };
    }
}
