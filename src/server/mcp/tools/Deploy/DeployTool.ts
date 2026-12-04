/**
 * The base of the Deploy tools: name, title, description and input schema come from
 * DEFINITIONS (exactly PHP's); each tool sets its name and writes handle() as in PHP.
 */
import type { JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { DEFINITIONS } from './definitions';

export abstract class DeployTool extends Tool {
    protected abstract readonly toolName: string;

    name(): string {
        return this.toolName;
    }

    title(): string {
        return DEFINITIONS[this.toolName].title;
    }

    description(): string {
        return DEFINITIONS[this.toolName].description;
    }

    override inputSchema(): JsonSchema {
        return DEFINITIONS[this.toolName].inputSchema;
    }
}
