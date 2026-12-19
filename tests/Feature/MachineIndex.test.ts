/** tests/Feature/MachineIndexTest.php */
import { expect, test } from 'vitest';
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, travelTo } from '@tests/harness';
import { withQueryLog } from '@tests/Support/logs/queryLog';

test('the machines page lists only the workspace machines', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await MachineFactory.new().for(workspace).environment(MachineEnvironment.Staging).create({
        name: 'staging-01',
        ip_address: '198.51.100.21',
        provider: 'Linode',
        services_count: 2,
        memory_used_mb: 1434,
        cpu_percent: 38,
        last_backup_at: now().subMinutes(21),
    });
    await MachineFactory.new().create({ name: 'someone-elses' });
    const first = (await workspace.machines().first()) as Machine;

    (await actingAs((await workspace.related<User>('owner'))!).get(`${workspace.url()}/machines`))
        .assertOk()
        .assertInertia((page) => page
            .component('workspace/Machines')
            .has('machines', 1)
            .where('tags', [])
            .where('machines.0', {
                id: first.id,
                name: 'staging-01',
                ip: '198.51.100.21',
                environment: 'staging',
                provider: 'Linode',
                providerManual: false,
                region: null,
                regionManual: false,
                tier: null,
                tags: [],
                services: 2,
                memory: '1.4 GiB',
                memoryMb: 1434,
                cpu: 38,
                iconUrl: null,
                lastBackup: '21m ago',
                lastBackupAt: first.last_backup_at!.toIso8601String(),
                uid: null,
                connection: 'demo',
                daemonVersion: null,
                lastSeen: null,
                inventory: null,
                facts: null,
                disks: [],
                diskPercent: null,
                maintenance: null,
                setup: null,
                setupFindings: null,
            }));
});

test('the machines list sends what it shows of a scan, and the machine page the whole scan', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ inventory: {
        scanned_at: 1_764_000_000,
        complete: true,
        services: [{
            key: 'systemd:nginx.service', name: 'nginx.service', kind: 'web', manager: 'systemd', status: 'running',
            ports: [80, 443], confidence: 90, exec: '/usr/sbin/nginx -g daemon off;', config_paths: ['/etc/nginx/nginx.conf'],
            details: { unit: 'nginx.service' },
        }],
        listeners: [{ proto: 'tcp', address: '0.0.0.0', port: 80, pid: 812, exe: '/usr/sbin/nginx' }],
        unknown: [],
        warnings: ['docker socket unreachable'],
        scheduled: [{ source: 'crontab', schedule: '0 3 * * *', command: 'backup.sh' }],
        firewall: [{ port: 22, action: 'allow' }],
        certificates: [],
    } }).save();
    const owner = (await workspace.related<User>('owner'))!;

    (await actingAs(owner).get(`${workspace.url()}/machines`))
        .assertOk()
        .assertInertia((page) => page
            .component('workspace/Machines')
            .where('machines.0.inventory.complete', true)
            .where('machines.0.inventory.warnings', ['docker socket unreachable'])
            .where('machines.0.inventory.listeners.0.exe', '/usr/sbin/nginx')
            .where('machines.0.inventory.services.0', {
                key: 'systemd:nginx.service', name: 'nginx.service', kind: 'web', manager: 'systemd',
                status: 'running', ports: [80, 443], confidence: 90,
                label: null, icon: null, found: null, hidden: false,
            })
            .missing('machines.0.inventory.scheduled')
            .missing('machines.0.inventory.firewall')
            .missing('machines.0.inventory.certificates'));

    (await actingAs(owner).get(workspace.url(`machines/${machine.id}`)))
        .assertOk()
        .assertInertia((page) => page
            .component('workspace/MachineShow')
            .where('machine.inventory.scheduled.0.command', 'backup.sh')
            .where('machine.inventory.services.0.exec', '/usr/sbin/nginx -g daemon off;'));
});

test('outsiders cannot list a workspace machines', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await UserFactory.new().create()).get(`${workspace.url()}/machines`)).assertForbidden();
});

test('the first update scan determines setup, including ties, stale scans and missing jobs', async () => {
    travelTo(new Date('2026-01-01T10:00:00Z'));
    const workspace = await WorkspaceFactory.new().create();
    const owner = (await workspace.related<User>('owner'))!;
    for (let i = 1; i <= 5; i++) {
        const machine = await MachineFactory.new().for(workspace).create({
            name: 'web-' + i, last_seen_at: now(), inventory: { services: [] }, uid: 'uid-' + i,
        });
        if (i === 5) continue;
        for (const n of [2, 1]) {
            const created = now().subMinutes(i === 1 ? 1 : 50 - n);
            const state = n === 1 && i <= 2 ? 'running' : 'succeeded';
            await DaemonJob.query().create({
                id: '00000000-0000-4000-8000-0000000000' + i + n,
                machine_id: machine.id, kind: 'package_updates', state, log: [],
                created_at: created, updated_at: i === 3 ? now() : created,
            });
        }
    }

    const { result, queries } = await withQueryLog(() => actingAs(owner).get(workspace.url('machines')));
    result.assertOk().assertInertia((page) => page.has('machines', 5)
        .where('machines.0.setup', 'securing').where('machines.1.setup', null)
        .where('machines.2.setupFindings', (n: unknown) => typeof n === 'number')
        .where('machines.3.setupFindings', null).where('machines.4.setupFindings', null));
    expect(queries.filter((q) => q.includes('daemon_jobs'))).toHaveLength(1);

    const { result: partial, queries: skipped } = await withQueryLog(() => actingAs(owner).withHeaders({
        'X-Inertia': 'true', 'X-Inertia-Version': String(result.inertiaPage().version ?? ''),
        'X-Inertia-Partial-Component': 'workspace/Machines', 'X-Inertia-Partial-Data': 'tags',
    }).get(workspace.url('machines')));
    partial.assertOk().assertJsonPath('props.tags', []).assertJsonMissingPath('props.machines');
    expect(skipped.some((q) => q.includes('daemon_jobs'))).toBe(false);
    expect(skipped.some((q) => q.includes('saved_views'))).toBe(false);
});
