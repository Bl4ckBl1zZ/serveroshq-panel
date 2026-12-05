/** App\Mcp\Tools\ExternalService\GetExternalService (get_external_service). */
import { ExternalServices } from "@/server/support/ExternalServices/ExternalServices";
import type { McpContext } from "../../McpContext";
import { Schema, type JsonSchema } from "../../Schema";
import { Tool } from "../../Tool";
import { ExternalServiceRefs } from "./ExternalServiceRefs";

export class GetExternalService extends Tool {
    static override phpClass =
        "App\\Mcp\\Tools\\ExternalService\\GetExternalService";

    name(): string {
        return "get_external_service";
    }

    title(): string {
        return "Get an external service";
    }

    description(): string {
        return "One external service: its kind, provider, address, notes, status, and which services on which machines use it (with the link ids unlink_external_service takes).";
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            { external_service: ExternalServiceRefs.schema() },
            ["external_service"],
        );
    }

    async handle(
        context: McpContext,
        args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
        const service = await ExternalServiceRefs.find(
            context,
            args.external_service,
        );

        return {
            externalService: ExternalServiceRefs.present(
                await ExternalServices.detail(service),
            ),
        };
    }
}
