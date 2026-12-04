/** tests/Feature/AdminNavTest.php */
import { expect, test } from 'vitest';
import { inertia } from '@/server/http/inertia';
import { AdminAction } from '@/server/models/AdminAction';
import type { User } from '@/server/models/User';
import { Model } from '@/server/orm/Model';
import { AdminPages } from '@/server/support/Admin/AdminPages';
import { AdminNavItem } from '@/server/support/Extensions/AdminNavItem';
import { Extensions, extensions, setExtensions } from '@/server/support/Extensions/Extensions';
import { UserFactory } from '@tests/factories';
import { actingAs, testRoute, type AssertableInertia } from '@tests/harness';

class AdminNavTestModel extends Model {
    static override table = 'users';
    static override phpClass = 'AdminNavTestModel';
}

async function adminNavKeys(ext: Extensions, user: User): Promise<[string, string[]][]> {
    return (await ext.adminNavFor(user)).map((group) => [group.key, group.items.map((item) => item.key)]);
}

test('without the packages, the admin sidebar has only the pages the panel serves itself', async () => {
    const ext = setExtensions(new Extensions());
    AdminPages.register(ext);
    const admin = await UserFactory.new().admin().create();

    expect(await adminNavKeys(ext, admin)).toEqual([['platform', ['pulse']]]);

    testRoute('get', 'admin/nav-test', () => inertia('errors/Error'), { name: 'admin.nav-test', middleware: ['web'] });
    (await actingAs(admin).get('/oauth/authorize?client_id=none')).assertInertia((page: AssertableInertia) => page.missing('adminNav'));
    (await actingAs(admin).get('https://serveros.test/admin/nav-test')).assertOk().assertInertia((page: AssertableInertia) =>
        page
            .where('adminNav.0.key', 'platform')
            .where('adminNav.0.items.0', {
                key: 'pulse',
                label: 'Pulse',
                icon: 'heart-pulse',
                href: '/admin/pulse',
                components: [],
                badge: null,
                external: true,
            })
            .missing('anvilUnread')
            .missing('supportWaiting'),
    );

    expect(await ext.adminNavFor(await UserFactory.new().create())).toEqual([]);
    expect(await ext.adminNavFor(null)).toEqual([]);
});

test('admin sidebar items go where they say, whichever order they were added in', () => {
    const item = (key: string, after: string | null = null, before: string | null = null) =>
        new AdminNavItem({ key, label: key.charAt(0).toUpperCase() + key.slice(1), icon: 'rocket', path: `/admin/${key}`, group: 'growth', after, before });
    const keys = (items: AdminNavItem[]) => AdminNavItem.arrange(items).map((i) => i.key);

    expect(keys([item('reports'), item('exports'), item('imports'), item('jobs'), item('queues', null, 'reports'), item('logs', 'imports')])).toEqual([
        'queues',
        'reports',
        'exports',
        'imports',
        'logs',
        'jobs',
    ]);
    expect(keys([item('queues', null, 'reports'), item('logs', 'imports'), item('reports'), item('exports'), item('imports'), item('jobs')])).toEqual([
        'queues',
        'reports',
        'exports',
        'imports',
        'logs',
        'jobs',
    ]);
    expect(keys([item('a'), item('b'), item('c', 'a', 'b'), item('d', 'missing')])).toEqual(['a', 'c', 'b', 'd']);
    expect(keys([item('x', 'y'), item('y', 'x')])).toEqual(['x', 'y']);

    expect(() => new AdminNavItem({ key: 'k', label: 'K', icon: 'rocket', path: '/k', group: 'nowhere' })).toThrow(
        expect.objectContaining({ name: 'InvalidArgumentException' }),
    );
});

test('a package’s models can be what a staff action is about, under the name it gives', async () => {
    const ext = extensions();
    ext.addAuditTarget('test_admin_user', AdminNavTestModel.phpClass, (m) => `Model ${String(m.getKey())}`);
    const admin = await UserFactory.new().admin().create();
    const model = new AdminNavTestModel().forceFill({ id: 7 });

    await AdminAction.record(admin, 'test_admin_user.poked', model);

    const action = await AdminAction.query().sole();
    expect(action.target_type).toBe('test_admin_user');
    expect(action.target_id).toBe(7);
    expect(action.target_label).toBe('Model 7');
    expect(AdminAction.targets()).toMatchObject({ user: 'App\\Models\\User', test_admin_user: 'AdminNavTestModel' });
});
