/** App\Mcp\Tools\Tag\TagResources (tag_resources): put tags on machines or projects. */
import { transaction } from '@/server/db';
import type { Tag } from '@/server/models/Tag';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Tags, type TagType } from '@/server/support/Tags/Tags';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { TagRefs } from './TagRefs';

export class TagResources extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Tag\\TagResources';

    name(): string {
        return 'tag_resources';
    }

    title(): string {
        return 'Tag machines or projects';
    }

    description(): string {
        return 'Puts tags on machines or projects (type machine or project; resources by id or name). Tags are given by id or name; names that aren’t tags yet are made. A scoped tag (team:infra) takes the place of one in the same scope (team:web). With replace true, the tags given are exactly what each one ends up with (an empty list takes every tag off). Machine policies with tag rules follow the change at once.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                type: Schema.string('What to tag.', Object.keys(Tags.TYPES)),
                resources: Schema.array(Schema.string('A machine or project: its id or name.', null, 255), 'The machines or projects.', 500),
                tags: Schema.array(TagRefs.schema('A tag: its id or name.'), 'The tags.', Tags.MAX_PER_RESOURCE),
                replace: Schema.boolean('true: these are exactly the tags each one has; others come off.'),
            },
            ['type', 'resources', 'tags'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            type: ['required', 'in:' + Object.keys(Tags.TYPES).join(',')],
            resources: ['required', 'array', 'list', 'min:1', 'max:500'],
            tags: ['present', 'array', 'list', 'max:' + Tags.MAX_PER_RESOURCE],
            replace: ['sometimes', 'boolean'],
        });
        const type = data.type as TagType;
        const ids = await TagRefs.resources(context, type, data.resources as unknown[]);
        const replace = !(data.replace === undefined || data.replace === null || data.replace === false || data.replace === 0 || data.replace === '0' || data.replace === 'false');
        const [tags, changed] = await transaction(async (): Promise<[Tag[], number]> => {
            const resolved = await Tags.resolve(context.workspace, data.tags as unknown[], true);

            return [resolved, replace ? await Tags.change(context.workspace, type, ids, resolved) : await Tags.change(context.workspace, type, ids, null, resolved)];
        });
        if (changed === 0) {
            AuditContext.nothingChanged();
        } else {
            await context.record('tags.assign', null, null, { type, count: changed, added: tags.map((tag) => tag.name).join(', ') });
        }

        const present: Record<string, unknown>[] = [];
        for (const tag of tags) present.push(await TagRefs.present(tag, context));

        return { changed, tags: present };
    }
}
