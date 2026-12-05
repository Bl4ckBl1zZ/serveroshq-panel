/** App\Mcp\Tools\ExternalService\UpdateExternalService (update_external_service). */
import { AuditContext } from "@/server/support/Audit/AuditContext";
import { ExternalServices } from "@/server/support/ExternalServices/ExternalServices";
import type { McpContext } from "../../McpContext";
import { Schema, type JsonSchema } from "../../Schema";
import { Scopes } from "../../Scopes";
import { Tool } from "../../Tool";
import { ExternalServiceRefs } from "./ExternalServiceRefs";

const FIELDS = ["name", "kind", "provider", "logo", "url", "notes"] as const;

export class UpdateExternalService extends Tool {
    static override phpClass =
        "App\\Mcp\\Tools\\ExternalService\\UpdateExternalService";

    name(): string {
        return "update_external_service";
    }

    title(): string {
        return "Change an external service";
    }

    description(): string {
        return "Changes an external service’s name, kind, provider, logo, address or notes. Give only what changes; an empty string clears an optional field. Its sign-in details (host, port, username, password or keys, set in the panel) stay while the kind still uses them: a database, cache, queue or CDN keeps a host, port, username and password, storage keeps keys. A kind that doesn’t use them removes them, and signInRemoved says so.";
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                external_service: ExternalServiceRefs.schema(),
                name: Schema.string("A new name.", null, 80),
                ...ExternalServiceRefs.fields(),
            },
            ["external_service"],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(
        context: McpContext,
        args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
        const service = await ExternalServiceRefs.find(
            context,
            args.external_service,
        );
        const merged: Record<string, unknown> = {};
        for (const field of FIELDS) {
            const given = args[field];
            merged[field] =
                given === undefined
                    ? service.getAttribute(field)
                    : given === ""
                      ? null
                      : given;
        }
        const before = service.name;
        const hadLogin = ExternalServices.hasLogin(service);
        const data = ExternalServices.attributes(
            await this.validate(
                merged,
                ExternalServices.rules(context.workspace, service) as never,
                ExternalServices.messages(),
            ),
        );
        await service
            .fill({
                ...data,
                ...ExternalServices.keptLogins(String(data.kind), service),
            })
            .save();
        const changed = service.wasChanged();
        if (changed)
            await context.record(
                "external_service.update",
                service.name,
                null,
                before !== service.name ? { from: before } : {},
            );
        else AuditContext.nothingChanged();

        return {
            externalService: ExternalServiceRefs.present(
                await ExternalServices.detail(service),
            ),
            changed,
            signInRemoved: hadLogin && !ExternalServices.hasLogin(service),
        };
    }
}
