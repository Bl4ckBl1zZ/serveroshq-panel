/**
 * Port check (no Pest counterpart): DatabaseConsole's SQL, shell commands and host jobs match
 * what PHP builds, from port/oracle/probes/services_scaling_dbconsole.php.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { DatabaseConsole } from '@/server/support/Databases/DatabaseConsole';

type Command = [string, string, string | null, string | null, boolean, string];
type HostJob = [string, string, string, string | null, string | null, boolean, Record<string, unknown>];

const fixture = JSON.parse(readFileSync(path.join(__dirname, '../../../fixtures/services-scaling/database_console.json'), 'utf8')) as {
    nonce: string;
    sql: [string, string, string][];
    commands: Command[];
    hostJobs: HostJob[];
};

test('the SQL for each engine and action is PHP’s', () => {
    for (const [engine, action, sql] of fixture.sql) expect(DatabaseConsole.sql(engine, action, "SELECT 'x'")).toBe(sql);
});

test('the shell command is PHP’s, byte for byte', () => {
    for (const [engine, action, database, query, write, command] of fixture.commands) {
        expect(DatabaseConsole.command(engine, action, database, query, write, fixture.nonce)).toBe(command);
    }
});

test('the job for a database on the machine itself is PHP’s', () => {
    for (const [engine, service, action, database, query, write, job] of fixture.hostJobs) {
        expect(DatabaseConsole.hostJob(engine, service, action, database, query, write, fixture.nonce)).toEqual(job);
    }
});
