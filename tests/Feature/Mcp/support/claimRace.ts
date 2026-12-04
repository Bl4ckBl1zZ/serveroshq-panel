/**
 * One racer for McpUsage's "calls claimed at the same time" test, run as its own process
 * (like the PHP test's `php -r` children): argv = [sqlite file, start time in ms].
 * Prints "claimed" or "refused".
 */
import { TEST_ENV } from '../../../harness/env';

Object.assign(process.env, TEST_ENV, { DB_CONNECTION: 'sqlite', DB_DATABASE: process.argv[2] });

const { connect } = await import('@/server/db');
const { Plan } = await import('@/server/enums/Plan');
const { Workspace } = await import('@/server/models/Workspace');
const { McpUsage } = await import('@/server/support/Mcp/McpUsage');

await connect();
const workspace = new Workspace().forceFill({ id: 1, plan: Plan.Essential });

const start = Number(process.argv[3]);
while (Date.now() < start) await new Promise((resolve) => setTimeout(resolve, 5));

process.stdout.write((await McpUsage.claim(workspace)) === null ? 'refused' : 'claimed');
process.exit(0);
