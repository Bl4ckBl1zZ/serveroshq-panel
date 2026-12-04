/**
 * Builds the schema on SQLite through the Kysely migrations and writes the database
 * file (used by port/scripts/schema-diff.mjs).
 *
 *   cd next && npx tsx scripts/schema-build.ts /tmp/ours.sqlite
 */
import fs from 'node:fs';
import { buildSchemaDatabase } from '../src/server/db/testing';

const file = process.argv[2];
if (!file) {
    console.error('usage: tsx scripts/schema-build.ts <out.sqlite>');
    process.exit(1);
}
fs.writeFileSync(file, await buildSchemaDatabase());
