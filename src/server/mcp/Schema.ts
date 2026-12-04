/**
 * App\Mcp\Schema (app/Mcp/Schema.php): JSON Schema pieces for tool inputs. Key order
 * matches PHP's arrays, so `JSON.stringify(definition())` is byte-identical to json_encode.
 * An empty `properties` is `{}` (PHP's stdClass), never `[]`.
 */
export type JsonSchema = Record<string, unknown>;

const filled = (entries: Record<string, unknown>): JsonSchema => Object.fromEntries(Object.entries(entries).filter(([, v]) => v !== null && v !== undefined));

export const Schema = {
    object(properties: Record<string, JsonSchema> = {}, required: string[] = []): JsonSchema {
        const schema: JsonSchema = { type: 'object', properties, additionalProperties: false };
        if (required.length > 0) schema.required = required;
        return schema;
    },

    string(description: string, enumValues: string[] | null = null, maxLength: number | null = null): JsonSchema {
        return filled({ type: 'string', description, enum: enumValues, maxLength });
    },

    integer(description: string, minimum: number | null = null, maximum: number | null = null): JsonSchema {
        return filled({ type: 'integer', description, minimum, maximum });
    },

    boolean(description: string): JsonSchema {
        return { type: 'boolean', description };
    },

    array(items: JsonSchema, description: string, maxItems: number | null = null): JsonSchema {
        return filled({ type: 'array', items, description, maxItems });
    },

    machine(description = 'The machine: its id or its name (as list_machines shows).'): JsonSchema {
        return Schema.string(description, null, 120);
    },

    service(description = 'The service: its key (like docker:4f2a… or nginx.service), its name, or the label it was given in ServerOS (as list_services shows).'): JsonSchema {
        return Schema.string(description, null, 300);
    },

    confirm(what: string): JsonSchema {
        return Schema.string(`Type ${what} exactly, to confirm. Ask the person first: this can’t be undone.`, null, 200);
    },
};
