/** App\Mcp\Tools\TagTools: the workspace's tags, and tagging machines and projects. */
import type { ToolGroup } from '../ToolGroup';
import { CreateTag } from './Tag/CreateTag';
import { DeleteTag } from './Tag/DeleteTag';
import { ListTags } from './Tag/ListTags';
import { MergeTags } from './Tag/MergeTags';
import { TagResources } from './Tag/TagResources';
import { UntagResources } from './Tag/UntagResources';
import { UpdateTag } from './Tag/UpdateTag';

export const TagTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\TagTools',
    tools: () => [ListTags, CreateTag, UpdateTag, DeleteTag, MergeTags, TagResources, UntagResources],
};
