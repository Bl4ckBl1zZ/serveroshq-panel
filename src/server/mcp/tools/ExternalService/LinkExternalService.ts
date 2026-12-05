/** App\Mcp\Tools\ExternalService\LinkExternalService (link_external_service): a service on a machine uses an external service. */
import { ExternalServiceLink } from "@/server/models/ExternalServiceLink";
import { AuditContext } from "@/server/support/Audit/AuditContext";
import { ExternalServices } from "@/server/support/ExternalServices/ExternalServices";
import type { McpContext } from "../../McpContext";
import { Schema, type JsonSchema } from "../../Schema";
import { Scopes } from "../../Scopes";
import { Tool } from "../../Tool";
import { ExternalServiceRefs } from "./ExternalServiceRefs";

export class LinkExternalService extends Tool {
    static override phpClass =
        "App\\Mcp\\Tools\\ExternalService\\LinkExternalService";

    name(): string {
        return "link_external_service";
    }

    title(): string {
        return "Link a service to an external service";
    }

    description(): string {
        return "Says that a service on a machine uses an external service. The machine’s readme draws it in its wiring, and the machine’s Services tab lists the external service. The link follows the service when its container is recreated. Linking twice does nothing.";
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                external_service: ExternalServiceRefs.schema(),
                machine: Schema.machine(),
                service: Schema.service(),
            },
            ["external_service", "machine", "service"],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(
        context: McpContext,
        args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
        const external = await ExternalServiceRefs.find(
            context,
            args.external_service,
        );
        const machine = await context.machine(args.machine);
        const service = await ExternalServiceRefs.service(
            context,
            machine,
            args.service,
        );

        const exists = await ExternalServiceLink.query()
            .where("external_service_id", external.id)
            .where("machine_id", machine.id)
            .where("service", service.id)
            .exists();
        if (!exists) {
            await ExternalServiceLink.query().create({
                external_service_id: external.id,
                machine_id: machine.id,
                service: service.id,
            });
            await context.record(
                "external_service.link",
                external.name,
                machine,
                { service: service.name },
            );
        } else {
            AuditContext.nothingChanged();
        }

        return {
            externalService: ExternalServiceRefs.present(
                await ExternalServices.detail(external),
            ),
            changed: !exists,
        };
    }
}
