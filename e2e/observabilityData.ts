/**
 * Rows for the ui-observability spec, written straight into an e2e SQLite file
 * (the seed has no monitors, log lines, activity or status page): two monitors
 * (one up, one down) with checks and an outage, a status incident, a public
 * workspace status page, a machine status page, log lines on web-01, a few
 * activity rows and an import that couldn't be read.
 *
 *   node --import tsx e2e/observabilityData.ts <database>
 *
 * Every row carries a marker (the "obs-" names, ids from 9000) so `remove()`
 * takes them out again.
 */
import Database from 'better-sqlite3';

/** A machine's status page (free on every edition); the fleet page needs a paid feature. */
export const STATUS_SLUG = 'obs-worker';
export const FLEET_SLUG = 'obs-acme';

function stamp(ms: number): string {
    return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function day(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10);
}

export function remove(file: string): void {
    const db = new Database(file);
    db.exec(`
        delete from monitor_checks where monitor_id in (9001, 9002);
        delete from monitor_incidents where monitor_id in (9001, 9002);
        delete from monitors where id in (9001, 9002);
        delete from status_incident_updates where status_incident_id = 9001;
        delete from status_incidents where id = 9001;
        delete from workspace_status_pages where slug = '${FLEET_SLUG}';
        delete from status_pages where slug = '${STATUS_SLUG}';
        delete from log_entries where id >= 9000 and id < 9100;
        delete from log_counts where service = 'obs-shop';
        delete from activities where id >= 9000 and id < 9100;
        delete from imports where id = 9001;
    `);
    db.close();
}

/** `now` (ms) lets two databases get the same times (the sweep seeds Next's and the oracle's copy). */
export function seed(file: string, now: number = Date.now()): void {
    remove(file);
    const db = new Database(file);
    const created = stamp(now - 40 * 86_400_000);

    const daily: Record<string, [number, number, number]> = {};
    for (let i = 0; i < 30; i++) {
        daily[day(now - i * 86_400_000)] = [1440, i === 3 ? 1400 : 1440, 1440 * 120];
    }

    const insertMonitor = db.prepare(`insert into monitors (id, workspace_id, machine_id, name, type, url, host, port, interval_seconds, timeout_seconds, paused, alerts, status, failures,
        last_checked_at, last_response_ms, last_error, status_changed_at, ssl_expires_at, daily, created_at, updated_at)
        values (@id, 1, @machine, @name, @type, @url, @host, @port, 60, 10, 0, 1, @status, @failures, @checked, @ms, @error, @changed, @ssl, @daily, @created, @created)`);
    insertMonitor.run({
        id: 9001,
        machine: 1,
        name: 'obs-shop',
        type: 'http',
        url: 'https://shop.example.com/health',
        host: null,
        port: null,
        status: 'up',
        failures: 0,
        checked: stamp(now - 30_000),
        ms: 118,
        error: null,
        changed: stamp(now - 3 * 86_400_000),
        ssl: stamp(now + 10 * 86_400_000),
        daily: JSON.stringify(daily),
        created,
    });
    insertMonitor.run({
        id: 9002,
        machine: 3,
        name: 'obs-db',
        type: 'tcp',
        url: null,
        host: '10.0.0.3',
        port: 5432,
        status: 'down',
        failures: 4,
        checked: stamp(now - 20_000),
        ms: null,
        error: 'Connection refused.',
        changed: stamp(now - 25 * 60_000),
        ssl: null,
        daily: JSON.stringify(daily),
        created,
    });

    const check = db.prepare('insert into monitor_checks (monitor_id, checked_at, ok, response_ms, status_code, error) values (?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < 40; i++) {
        check.run(9001, stamp(now - i * 60_000), 1, 90 + ((i * 37) % 80), 200, null);
        check.run(9002, stamp(now - i * 60_000), i < 25 ? 0 : 1, i < 25 ? null : 4, null, i < 25 ? 'Connection refused.' : null);
    }
    db.prepare('insert into monitor_incidents (monitor_id, started_at, resolved_at, cause) values (?, ?, ?, ?)').run(9002, stamp(now - 25 * 60_000), null, 'Connection refused.');
    db.prepare('insert into monitor_incidents (monitor_id, started_at, resolved_at, cause) values (?, ?, ?, ?)').run(9001, stamp(now - 3 * 86_400_000), stamp(now - 3 * 86_400_000 + 40 * 60_000), 'Timed out after 10 s.');

    db.prepare(
        `insert into status_incidents (id, workspace_id, machine_id, title, impact, state, user_id, started_at, resolved_at, created_at, updated_at)
        values (9001, 1, null, 'Checkout is slow', 'partial', 'identified', 1, ?, null, ?, ?)`,
    ).run(stamp(now - 50 * 60_000), stamp(now - 50 * 60_000), stamp(now - 50 * 60_000));
    const update = db.prepare('insert into status_incident_updates (status_incident_id, state, message, user_id, created_at, updated_at) values (9001, ?, ?, 1, ?, ?)');
    update.run('investigating', 'We’re looking into it.', stamp(now - 50 * 60_000), stamp(now - 50 * 60_000));
    update.run('identified', 'The database is out of connections.', stamp(now - 20 * 60_000), stamp(now - 20 * 60_000));

    db.prepare(
        `insert into workspace_status_pages (workspace_id, slug, enabled, public, title, description, show_uptime, machines, monitors, new_machines, created_at, updated_at)
        values (1, ?, 1, 1, 'Acme status', 'How the shop is doing.', 1, ?, ?, 'machine', ?, ?)`,
    ).run(FLEET_SLUG, JSON.stringify([1, 3]), JSON.stringify([9001, 9002]), created, created);
    db.prepare(
        `insert into status_pages (machine_id, slug, enabled, public, title, description, services, include_new, show_uptime, created_at, updated_at)
        values (4, ?, 1, 1, 'Worker status', 'How the queue is doing.', null, 1, 1, ?, ?)`,
    ).run(STATUS_SLUG, created, created);

    const line = db.prepare('insert into log_entries (id, machine_id, service_key, service, logged_at, level, stream, message) values (?, 1, ?, ?, ?, ?, ?, ?)');
    const count = db.prepare('insert into log_counts (machine_id, minute, service, level, n) values (1, ?, ?, ?, 1) on conflict (machine_id, minute, service, level) do update set n = n + 1');
    const messages: [string, string][] = [
        ['info', 'GET /health 200 3ms'],
        ['info', 'GET /products 200 41ms'],
        ['warn', 'Slow query: select * from orders (812ms)'],
        ['error', 'SQLSTATE[08006] connection to server at "10.0.0.3" failed'],
        ['info', '{"level":"info","msg":"order placed","order":1042,"total":"19.90"}'],
        ['debug', 'cache miss: product:77'],
    ];
    for (let i = 0; i < 30; i++) {
        const [level, message] = messages[i % messages.length];
        const at = now - (30 - i) * 45_000;
        line.run(9000 + i, 'docker:obs-shop', 'obs-shop', at, level, level === 'error' ? 'stderr' : 'stdout', message);
        count.run(at - (at % 60_000), 'obs-shop', level);
    }

    const activity = db.prepare(
        `insert into activities (id, workspace_id, user_id, machine_id, action, subject, meta, created_at, actor_name, actor_email, source, ip, user_agent, request_id)
        values (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    activity.run(9000, 1, 1, 'service.restarted', 'nginx', null, stamp(now - 5 * 60_000), 'Test User', 'test@example.com', 'web', '203.0.113.7', 'Mozilla/5.0 (Macintosh) Chrome/131', 'b5c1e2f0-1111-4c3b-9d2a-000000000001');
    activity.run(9001, null, 3, 'monitor.down', 'obs-db', JSON.stringify({ error: 'Connection refused.' }), stamp(now - 25 * 60_000), null, null, null, null, null, null);
    activity.run(9002, 1, null, 'monitor.created', 'obs-shop', null, stamp(now - 2 * 86_400_000), 'Test User', 'test@example.com', 'mcp', null, null, null);

    // An import ServerOS couldn't read: ImportShow without a snapshot.
    db.prepare(
        `insert into imports (id, workspace_id, user_id, machine_id, platform, source, label, status, error, error_field, version, credentials, snapshot, read_at, created_at, updated_at)
        values (9001, 1, 1, 1, 'dokploy', 'api', 'https://dokploy.example.com', 'failed', 'Dokploy said the API key is wrong.', 'api_key', null, null, null, null, ?, ?)`,
    ).run(stamp(now - 10 * 60_000), stamp(now - 10 * 60_000));
    db.close();
}

if (process.argv[1]?.endsWith('observabilityData.ts')) {
    const file = process.argv[2];
    if (!file) throw new Error('Usage: node --import tsx e2e/observabilityData.ts <database>');
    seed(file);
    console.log(`Seeded the ui-observability rows into ${file}.`);
}
