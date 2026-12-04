/**
 * Extra data for the settings spec, on top of `npm run seed` (e2e/serve.mjs
 * runs both). A second user so the spec can change a password and turn
 * two-factor off without touching test@example.com:
 *
 *   security@example.com / password, two-factor on (TOTP secret below, one
 *   recovery code), a passkey named "Old laptop", and a session on another
 *   device.
 */
import crypto from 'node:crypto';
import { connect, db } from '@/server/db';
import { loadEnvFiles } from '@/server/laravel/env';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { SECURITY_USER } from './users';

async function main(): Promise<number> {
    loadEnvFiles();
    await import('@/server/models');
    await connect();
    const { UserFactory, WorkspaceFactory } = await import('../tests/factories');

    // A discovery scan on web-01, so the services table (ui-shared spec) has rows.
    await db()
        .updateTable('machines')
        .set({
            inventory: JSON.stringify({
                scanned_at: Math.floor(Date.now() / 1000),
                complete: true,
                listeners: [{ port: 80, address: '0.0.0.0', proto: 'tcp' }],
                services: [
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', manager: 'systemd', status: 'running', ports: [80, 443], confidence: 90, details: [] },
                    { key: 'docker:abc123abc123', name: 'shop-db', kind: 'database', manager: 'docker', status: 'running', ports: [5432], confidence: 90, details: [] },
                    { key: 'systemd:certbot.service', name: 'certbot', kind: 'other', manager: 'systemd', status: 'stopped', ports: [], confidence: 90, details: [] },
                ],
                scheduled: [{ source: 'crontab:root', schedule: '0 3 * * *', command: 'docker exec shop-db pg_dumpall > /root/dump.sql', user: 'root' }],
            }),
            inventory_scanned_at: now().format('Y-m-d H:i:s'),
        } as never)
        .where('name', '=', 'web-01')
        .where('inventory', 'is', null)
        .execute();

    // Its readme, written the way WriteMachineReadme writes it on an install with
    // no AI model (ReadmeWords::write answers fallback 'no_model'). Without it the
    // Readme tab queues WriteMachineReadme, which runs inline on the sync queue and
    // reaches ReadmeWords::write, not ported yet.
    const { Machine } = await import('@/server/models/Machine');
    const { MachineReadme } = await import('@/server/models/MachineReadme');
    const { ReadmeFacts } = await import('@/server/support/Machines/Readme/ReadmeFacts');
    const { ReadmeWords } = await import('@/server/support/Machines/Readme/ReadmeWords');
    const web = await Machine.query().with('workspace').where('name', 'web-01').first();
    if (web !== null && web.inventory != null) {
        const facts = await new ReadmeFacts().build(web);
        const written = ReadmeWords.fallback(facts, 'no_model');
        const readme = await MachineReadme.query().firstOrNew({ machine_id: web.id });
        await readme
            .forceFill({
                state: MachineReadme.READY,
                facts_hash: ReadmeWords.hash(facts),
                sections: written.sections,
                source: written.source,
                model: written.model,
                reason: written.reason,
                generated_at: now(),
            })
            .save();
    }

    const existing = await db().selectFrom('users').select('id').where('email', '=', SECURITY_USER.email).executeTakeFirst();
    if (existing) return 0;

    const user = await UserFactory.new().createOne({
        name: 'Sam Security',
        email: SECURITY_USER.email,
        nav_layout: 'sidebar',
        two_factor_secret: encrypt(SECURITY_USER.totpSecret),
        two_factor_recovery_codes: encrypt(JSON.stringify([SECURITY_USER.recoveryCode])),
        two_factor_confirmed_at: now(),
    });
    const userId = Number(user.getAttribute('id'));
    await WorkspaceFactory.new().createOne({ name: 'Beta', slug: 'beta', owner_id: userId });

    const stamp = now().subDays(3).format('Y-m-d H:i:s');
    await db()
        .insertInto('passkeys')
        .values({
            user_id: userId,
            name: SECURITY_USER.passkey,
            credential_id: crypto.randomBytes(16).toString('base64url'),
            credential: JSON.stringify({ aaguid: '00000000-0000-0000-0000-000000000000' }),
            created_at: stamp,
            updated_at: stamp,
        } as never)
        .execute();

    await db()
        .insertInto('sessions')
        .values({
            id: crypto.randomBytes(20).toString('hex'),
            user_id: userId,
            ip_address: '198.51.100.7',
            user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
            payload: Buffer.from(JSON.stringify({ _token: 'other-device' })).toString('base64'),
            last_activity: Math.floor(Date.now() / 1000) - 3600,
        } as never)
        .execute();

    console.log(`Seeded ${SECURITY_USER.email} for the settings spec.`);
    return 0;
}

main().then(
    (code) => process.exit(code),
    (e) => {
        console.error(e);
        process.exit(1);
    },
);
