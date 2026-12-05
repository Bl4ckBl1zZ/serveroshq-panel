/** App\Mcp\Tools\ExternalService\ListExternalServices (list_external_services). */
import { ExternalServices } from "@/server/support/ExternalServices/ExternalServices";
import type { McpContext } from "../../McpContext";
import { Tool } from "../../Tool";
import { ExternalServiceRefs } from "./ExternalServiceRefs";

export class ListExternalServices extends Tool {
    static override phpClass =
        "App\\Mcp\\Tools\\ExternalService\\ListExternalServices";

    name(): string {
        return "list_external_services";
    }

    title(): string {
        return "List external services";
    }

    description(): string {
        return "Lists the workspace’s external services: things its apps use that don’t run on its machines, like a managed database or object storage. Each has its id, name, kind, provider, address, status (unknown when nothing checks it) and which services on which machines use it. They show at the end of the Services page and in each machine readme’s wiring.";
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        const rows = await ExternalServices.rows(context.workspace);

        return {
            externalServices: rows.map((row) =>
                ExternalServiceRefs.present(row),
            ),
            url: context.url("/services"),
        };
    }
}
