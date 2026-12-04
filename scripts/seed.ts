/**
 * Dev seed (database/seeders/DatabaseSeeder.php plus enough to browse the panel):
 * a verified user, a workspace they own, and a few machines.
 *
 *   npm run seed                      # DB_* from the env / .env, like migrate
 *   DB_DATABASE=/tmp/panel.sqlite npm run migrate && DB_DATABASE=/tmp/panel.sqlite npm run seed
 *
 * Sign in as test@example.com / password. Running it again is a no-op when the
 * user already exists. Uses the model factories from tests/factories.
 */
import { connect, db } from '@/server/db';
import { loadEnvFiles } from '@/server/laravel/env';
import { now } from '@/server/laravel/clock';

async function main(): Promise<number> {
    loadEnvFiles();
    await import('@/server/models');
    await connect();
    const { MachineFactory, UserFactory, WorkspaceFactory } = await import('../tests/factories');

    const existing = await db().selectFrom('users').select('id').where('email', '=', 'test@example.com').executeTakeFirst();
    if (existing) {
        console.log('Seed data is already there (test@example.com).');
        return 0;
    }

    const user = await UserFactory.new().createOne({ name: 'Test User', email: 'test@example.com', nav_layout: 'sidebar' });
    const workspace = await WorkspaceFactory.new().createOne({ name: 'Acme', slug: 'acme', owner_id: user.getAttribute('id') });

    const machines = [
        { name: 'web-01', ip_address: '203.0.113.10', provider: 'Hetzner', services_count: 4, memory_used_mb: 3072, cpu_percent: 18 },
        { name: 'web-02', ip_address: '203.0.113.11', provider: 'Hetzner', services_count: 3, memory_used_mb: 2048, cpu_percent: 9 },
        { name: 'db-01', ip_address: '203.0.113.20', provider: 'DigitalOcean', services_count: 2, memory_used_mb: 6144, cpu_percent: 34 },
        { name: 'worker-01', ip_address: '203.0.113.30', provider: 'Vultr', services_count: 5, memory_used_mb: 1536, cpu_percent: 52 },
    ];
    for (const m of machines) {
        await MachineFactory.new().createOne({ ...m, workspace_id: workspace.getAttribute('id'), last_backup_at: now().subMinutes(42) });
    }

    console.log(`Seeded test@example.com / password, workspace "acme", ${machines.length} machines.`);
    return 0;
}

main().then(
    (code) => process.exit(code),
    (e) => {
        console.error(e);
        process.exit(1);
    },
);
