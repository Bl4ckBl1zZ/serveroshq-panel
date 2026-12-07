/** App\Mcp\Tools\ExternalService\ExternalServiceRefs: external services and the machine services that use them, by id or name. */
import { sql } from "kysely";
import { ExternalService } from "@/server/models/ExternalService";
import type { Machine } from "@/server/models/Machine";
import { ServiceLabels } from "@/server/support/Deploys/ServiceLabels";
import {
    ExternalServices,
    type ExternalRow,
    type LinkableService,
} from "@/server/support/ExternalServices/ExternalServices";
import type { McpContext } from "../../McpContext";
import { Schema, type JsonSchema } from "../../Schema";
import { ToolError } from "../../ToolError";

export const ExternalServiceRefs = {
    schema(
        description = "The external service: its id or name (as list_external_services shows).",
    ): JsonSchema {
        return Schema.string(description, null, 80);
    },

    /** The fields create and update take. */
    fields(): Record<string, JsonSchema> {
        return {
            kind: Schema.string(
                "What it is. A service that already has another kind (a Railway import) keeps it.",
                [...ExternalService.ADDABLE_KINDS],
            ),
            provider: Schema.string(
                "Who runs it, like Cloudflare R2 or PlanetScale.",
                null,
                80,
            ),
            logo: Schema.string(
                "A brand logo by its simple-icons slug, like planetscale or cloudflare. Without one, the kind’s icon shows.",
                null,
                60,
            ),
            url: Schema.string(
                "Its address: a URL or a host like db.example.com:5432. Only shown, ServerOS doesn’t connect to it. Never put passwords or keys in it.",
                null,
                2048,
            ),
            notes: Schema.string(
                "Notes for people (up to 2000 characters). Never put passwords or keys in them.",
                null,
                2000,
            ),
        };
    },

    async find(
        context: McpContext,
        reference: unknown,
    ): Promise<ExternalService> {
        const ref = String(reference ?? "").trim();
        if (ref === "")
            throw new ToolError(
                "Say which external service: its id or name. list_external_services shows them.",
            );

        const query = () =>
            ExternalService.query().where("workspace_id", context.workspace.id);
        if (/^\d+$/.test(ref)) {
            const found = await query().whereKey(Number(ref)).first();
            if (found !== null) return found;
        }
        const found = await query()
            .whereRaw(sql`lower(name) = ${ref.toLowerCase()}`)
            .first();
        if (found !== null) return found;

        throw new ToolError(
            `No external service “${ref}” in ${context.workspace.name}. list_external_services shows them.`,
        );
    },

    /** The service on the machine a link is for: by its key, name or label, among the ones that can be linked. */
    async service(
        context: McpContext,
        machine: Machine,
        reference: unknown,
    ): Promise<LinkableService> {
        const ref = String(reference ?? "").trim();
        const linkable = await ExternalServices.linkable(machine);
        const lower = ref.toLowerCase();
        const direct = linkable.filter(
            (s) =>
                s.id === ref || s.key === ref || s.name.toLowerCase() === lower,
        );
        if (direct.length === 1) return direct[0];

        const identity = ServiceLabels.identity(
            await context.service(machine, ref),
        );
        const found = linkable.find((s) => s.id === identity);
        if (found === undefined)
            throw new ToolError(
                `${machine.name} doesn’t list “${ref}” as a service it runs now, so it can’t be linked.`,
            );

        return found;
    },

    present(row: ExternalRow): Record<string, unknown> {
        return {
            id: row.id,
            name: row.name,
            kind: row.kind,
            provider: row.provider,
            logo: row.logo,
            url: row.url,
            host: row.host,
            port: row.port,
            notes: row.notes,
            source: row.source,
            status: row.status,
            usedBy: row.links.map((link) => ({
                link: link.id,
                machine: link.machine,
                service: link.name,
                key: link.service,
                runningNow: link.present,
            })),
            page: row.href,
        };
    },
};
