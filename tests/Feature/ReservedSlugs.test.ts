/** tests/Feature/ReservedSlugsTest.php */
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { allRoutes, domainHost } from '@/server/http/router';
import { Edition } from '@/server/support/Edition';
import { WorkspaceSlugs, workspaceSlugs } from '@/server/support/WorkspaceSlugs';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { WorkspaceFactory } from '@tests/factories';
import type { User } from '@/server/models/User';
import { actingAs, pestTest, route } from '@tests/harness';

test('every fixed first path segment on the dashboard host is a reserved workspace slug', () => {
    const edition = Edition.current();
    const taken = [
        ...new Set(
            allRoutes()
                .filter((route) => [null, Dashboard.host()].includes(domainHost(route.domain[edition] ?? null)) && !route.uri.startsWith('{'))
                .map((route) => route.uri.split('/', 2)[0])
                .filter(
                    (segment) =>
                        segment.length >= WorkspaceSlugs.MIN_LENGTH &&
                        segment.length <= WorkspaceSlugs.MAX_LENGTH &&
                        WorkspaceSlugs.PATTERN_REGEX.test(segment) &&
                        !segment.startsWith('livewire-'),
                ),
        ),
    ].sort();

    expect(taken.filter((segment) => !WorkspaceSlugs.RESERVED.includes(segment))).toEqual([]);
});

pestTest('reserved words can’t be taken as a workspace slug', [['cloud'], ['login'], ['dashboard'], ['settings'], ['api'], ['oauth'], ['invitations'], ['themes'], ['creators']], async (slug: string) => {
    expect(await workspaceSlugs().problemWith(slug)).toBe('That name is reserved.');
});

test('fixed pages win over a workspace with a reserved slug', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await workspace.forceFill({ slug: 'workspaces' }).save();

    (await actingAs((await workspace.related<User>('owner'))!).get('https://' + Dashboard.host() + '/workspaces'))
        .assertOk()
        .assertInertia((page) => page.component('workspaces/Index'));
    expect(route('workspace.home', { workspace: 'acme' })).toBe(Dashboard.url('acme'));
});

test('the slug check lists workspaces whose slug is now reserved', async () => {
    await WorkspaceFactory.new().create({ slug: 'fine-one' });
    await (await WorkspaceFactory.new().create()).forceFill({ slug: 'cloud' }).save();
    await (await WorkspaceFactory.new().create()).forceFill({ slug: 'oauth' }).save();

    await artisan('workspaces:reserved-slugs').expectsOutputToContain('cloud').expectsOutputToContain('oauth').doesntExpectOutputToContain('fine-one').assertFailed();
});

test('the slug check passes when no slug collides', async () => {
    await WorkspaceFactory.new().create({ slug: 'fine-one' });

    await artisan('workspaces:reserved-slugs').assertSuccessful();
});
