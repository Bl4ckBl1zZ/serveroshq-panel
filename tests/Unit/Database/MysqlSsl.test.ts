/**
 * MYSQL_ATTR_SSL_CA (Pdo\Mysql::ATTR_SSL_CA in config/database.php) reaches mysql2 as `ssl.ca`,
 * the CA file's contents, for the default connection and named ones. Checked against a real
 * MySQL 8.4 that only takes TLS, with a private CA: refused without the setting, connected with
 * it (port/STUBS.md, Foundation).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { MYSQL_ATTR_SSL_CA } from '@/server/config/database';
import { dbConfigFromEnv, mysqlSslOptions } from '@/server/db';
import databaseConfig from '@/server/config/database';

const saved = { ...process.env };
afterEach(() => {
    process.env = { ...saved };
});

it('reads the CA file into ssl.ca, and leaves plain TCP alone without it', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mysql-ca-')), 'ca.pem');
    fs.writeFileSync(file, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
    expect(mysqlSslOptions(file).ssl?.ca.toString()).toContain('BEGIN CERTIFICATE');
    expect(mysqlSslOptions(null)).toEqual({});
    expect(mysqlSslOptions('')).toEqual({});
});

it('takes MYSQL_ATTR_SSL_CA from the environment, as config/database.php does', () => {
    Object.assign(process.env, { DB_CONNECTION: 'mysql', MYSQL_ATTR_SSL_CA: '/etc/ssl/db-ca.pem' });
    expect(dbConfigFromEnv().sslCa).toBe('/etc/ssl/db-ca.pem');
    const mysql = (databaseConfig() as { connections: { mysql: { options: Record<number, string> } } }).connections.mysql;
    expect(mysql.options[MYSQL_ATTR_SSL_CA]).toBe('/etc/ssl/db-ca.pem');
    delete process.env.MYSQL_ATTR_SSL_CA;
    expect(dbConfigFromEnv().sslCa).toBeNull();
});
