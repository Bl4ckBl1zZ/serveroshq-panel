/**
 * Data for the pulse spec, written into the e2e database through the app's own code
 * (DB_DATABASE picks the file):
 *
 *   pulse@example.com / password: staff, two-factor on (PULSE_ADMIN.totpSecret);
 *   pulse-member@example.com / password: not staff (PULSE_MEMBER);
 *   Pulse rows from the last minutes: a server, slow requests, an exception, a slow job,
 *   a slow query, a slow outgoing request, cache reads, queue counts and user requests.
 *
 *   DB_DATABASE=e2e/.results/e2e.sqlite node --import tsx e2e/pulseData.ts
 */
import { connect, db } from '@/server/db';
import { loadEnvFiles } from '@/server/laravel/env';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { PULSE_ADMIN, PULSE_MEMBER } from './users';

async function main(): Promise<number> {
    loadEnvFiles();
    await import('@/server/models');
    await connect();
    const { UserFactory } = await import('../tests/factories');
    const { Pulse } = await import('@/server/support/Pulse/Pulse');

    let id = (await db().selectFrom('users').select('id').where('email', '=', PULSE_ADMIN.email).executeTakeFirst())?.id;
    if (id === undefined) {
        const user = await UserFactory.new().createOne({
            name: 'Pat Pulse',
            email: PULSE_ADMIN.email,
            is_admin: true,
            nav_layout: 'sidebar',
            two_factor_secret: encrypt(PULSE_ADMIN.totpSecret),
            two_factor_recovery_codes: encrypt(JSON.stringify(['pulse-recover-1'])),
            two_factor_confirmed_at: now(),
        });
        id = Number(user.getAttribute('id'));
    }

    if ((await db().selectFrom('users').select('id').where('email', '=', PULSE_MEMBER.email).executeTakeFirst()) === undefined) {
        await UserFactory.new().createOne({ name: 'Max Member', email: PULSE_MEMBER.email, is_admin: false, nav_layout: 'sidebar' });
    }

    Pulse.startRecording();
    const t = Math.floor(Date.now() / 1000);
    const json = (value: unknown) => JSON.stringify(value).replace(/\//g, '\\/');
    Pulse.set('system', 'e2e-web', json({ name: 'e2e-web', cpu: 37, memory_used: 1536, memory_total: 4096, storage: [{ directory: '/', total: 51200, used: 20480 }] }), t);
    for (let i = 0; i < 20; i++) {
        Pulse.record('cpu', 'e2e-web', 20 + ((i * 7) % 40), t - i * 60).avg().onlyBuckets();
        Pulse.record('memory', 'e2e-web', 1400 + i * 10, t - i * 60).avg().onlyBuckets();
        Pulse.record('processed', 'database:default', null, t - i * 60).count().onlyBuckets();
        if (i % 3 === 0) Pulse.record('queued', 'database:default', null, t - i * 60).count().onlyBuckets();
    }
    Pulse.record('slow_request', json(['GET', '/e2e/slow', 'App\\Http\\Controllers\\E2eController@show']), 1800, t - 30).max().count();
    // Slower and more often than anything a dev server records on its own, so it leads either way.
    for (let i = 0; i < 40; i++) Pulse.record('slow_request', json(['POST', '/e2e/slower', 'Closure']), i === 0 ? 900_000 : 2100, t - 20 - i).max().count();
    Pulse.record('exception', json(['App\\Exceptions\\E2eBoom', 'app/Http/Controllers/E2eController.php:12']), t - 90, t - 90).max().count();
    Pulse.record('slow_job', 'App\\Jobs\\E2eSlowJob', 2600, t - 40).max().count();
    Pulse.record('slow_query', json(['select * from "machines" where "workspace_id" = ?', 'app/Models/Machine.php:40']), 1400, t - 50).max().count();
    Pulse.record('slow_outgoing_request', json(['GET', 'https://api.example.com/e2e']), 2200, t - 70).max().count();
    for (const key of ['settings', 'settings', 'flags']) Pulse.record('cache_hit', key, null, t - 10).count();
    Pulse.record('cache_miss', 'flags', null, t - 10).count();
    for (let i = 0; i < 4; i++) Pulse.record('user_request', String(id), null, t - i).count();
    Pulse.record('user_job', String(id), null, t - 5).count();
    await Pulse.ingest();

    console.log(`Seeded ${PULSE_ADMIN.email}, ${PULSE_MEMBER.email} and Pulse rows for the pulse spec.`);
    return 0;
}

main().then(
    (code) => process.exit(code),
    (e: unknown) => {
        console.error(e);
        process.exit(1);
    },
);
