/** App\Mcp\Tools\Tag\TagRefs: tags and the machines or projects they go on, by id or name. */
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { Tag } from '@/server/models/Tag';
import { Tags, type TagType } from '@/server/support/Tags/Tags';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { ToolError } from '../../ToolError';
import { Projects } from '../Project/Projects';

/** A tag made from a machine label can be longer than a new one: a 40-character key, a colon and a 100-character value. */
const LONGEST_NAME = 141;

export const TagRefs = {
    schema(description = 'The tag: its id or name (as list_tags shows).'): JsonSchema {
        return Schema.string(description, null, LONGEST_NAME);
    },

    async find(context: McpContext, reference: unknown): Promise<Tag> {
        const ref = String(reference ?? '').trim();
        if (ref === '') {
            throw new ToolError('Say which tag: its id or name. list_tags shows them.');
        }
        const tag = await Tags.find(context.workspace, ref);
        if (tag === null) {
            throw new ToolError(`No tag “${ref}” in ${context.workspace.name}. list_tags shows them.`);
        }
        return tag;
    },

    async resources(context: McpContext, type: TagType, references: unknown[]): Promise<number[]> {
        const ids: number[] = [];
        for (const reference of references) {
            ids.push(type === 'machine' ? (await context.machine(reference)).id : (await Projects.find(context, reference)).id);
        }
        return [...new Set(ids)];
    },

    async present(tag: Tag, _context: McpContext, members = false): Promise<Record<string, unknown>> {
        const out: Record<string, unknown> = {
            id: tag.id,
            name: tag.name,
            scope: tag.scope(),
            color: tag.color,
            description: tag.description ?? null,
            machineCount: await tag.machines().count(),
            projectCount: await tag.projects().count(),
        };
        if (members) {
            out.machines = ((await tag.machines().orderBy('name').get()) as Machine[]).map((m) => ({ id: m.id, name: m.name }));
            out.projects = ((await tag.projects().orderBy('name').get()) as Project[]).map((p) => ({ id: p.uid, name: p.name }));
        }
        return out;
    },
};
