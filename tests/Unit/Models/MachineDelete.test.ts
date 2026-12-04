/**
 * Machine's HasTags `deleted` hook. machine.delete() can't reach it yet: the
 * `deleting` hook (AppNodes::machineLeaving) is not ported and throws, and the
 * test setup loads the models before vi.mock could replace it. So the row is
 * removed with the query builder and the `deleted` event fired directly.
 */
import { describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { Machine, Tag } from '@/server/models';
import { MachineFactory } from '@tests/factories';

type Fires = { fireModelEvent(event: string): Promise<boolean> };

describe('Machine deleted (HasTags)', () => {
    it('drops its tag links, and only its own', async () => {
        const machine = await MachineFactory.new().create();
        const other = await MachineFactory.new().create({ workspace_id: machine.workspace_id });
        const tag = await Tag.forceCreate({ workspace_id: machine.workspace_id, name: 'env:prod', key: 'env:prod', color: 'blue' });
        await machine.tags().attach(tag.id);
        await other.tags().attach(tag.id);
        expect(await machine.tagIds()).toEqual([tag.id]);

        await Machine.query().whereKey(machine.id).delete();
        await (machine as unknown as Fires).fireModelEvent('deleted');

        expect(await Machine.count()).toBe(1);
        const rows = await db().selectFrom('taggables').select(['taggable_type', 'taggable_id']).execute();
        expect(rows).toEqual([{ taggable_type: 'machine', taggable_id: other.id }]);
    });
});
