/** App\Mcp\Tools\ExternalService\UnlinkExternalService (unlink_external_service). */
import { ExternalServiceLink } from "@/server/models/ExternalServiceLink";
import type { Machine } from "@/server/models/Machine";
import { ExternalServices } from "@/server/support/ExternalServices/ExternalServices";
import type { McpContext } from "../../McpContext";
import { Schema, type JsonSchema } from "../../Schema";
import { Scopes } from "../../Scopes";
import { Tool } from "../../Tool";
import { ToolError } from "../../ToolError";
import { ExternalServiceRefs } from "./ExternalServiceRefs";

export class UnlinkExternalService extends Tool {
    static override phpClass =
        "App\\Mcp\\Tools\\ExternalService\\UnlinkExternalService";

    name(): string {
        return "unlink_external_service";
    }

    title(): string {
        return "Unlink a service from an external service";
    }

    description(): string {
        return "Removes a link between a service on a machine and an external service: give the link id (get_external_service lists them under usedBy), which also works for a service that is gone. Nothing changes on the machine or at the external service.";
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                external_service: ExternalServiceRefs.schema(),
                link: Schema.integer(
                    "The link’s id, from usedBy in get_external_service.",
                    1,
                ),
            },
            ["external_service", "link"],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(
        context: McpContext,
        args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            external_service: ["required"],
            link: ["required", "integer"],
        });
        const external = await ExternalServiceRefs.find(
            context,
            data.external_service,
        );
        const link = await ExternalServiceLink.query()
            .where("external_service_id", external.id)
            .whereKey(Number(data.link))
            .first();
        if (link === null)
            throw new ToolError(
                `${external.name} has no link #${String(data.link)}. get_external_service lists its links.`,
            );

        const machine = await link.related<Machine>("machine");
        const name =
            (await ExternalServices.linkable(machine)).find(
                (s) => s.id === link.service,
            )?.name ?? ExternalServices.nameOf(link.service);
        await link.delete();
        await context.record(
            "external_service.unlink",
            external.name,
            machine,
            { service: name },
        );

        return {
            externalService: ExternalServiceRefs.present(
                await ExternalServices.detail(external),
            ),
        };
    }
}
