/**
 * The base of the Service tools: name, title, description, input schema and annotations come
 * from DEFINITIONS (exactly PHP's); each tool sets its name and writes handle() as in PHP.
 */
import type { WorkspacePermission as Permission } from '@/server/enums/WorkspacePermission';
import type { JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { DEFINITIONS } from './definitions';

export abstract class ServiceTool extends Tool {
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

    override scope(): string {
        return DEFINITIONS[this.toolName].scope;
    }

    override permission(): Permission | null {
        return DEFINITIONS[this.toolName].permission as Permission | null;
    }

    override destructive(): boolean {
        return DEFINITIONS[this.toolName].destructive;
    }

    override idempotent(): boolean {
        return DEFINITIONS[this.toolName].idempotent;
    }

    override openWorld(): boolean {
        return DEFINITIONS[this.toolName].openWorld;
    }
}
