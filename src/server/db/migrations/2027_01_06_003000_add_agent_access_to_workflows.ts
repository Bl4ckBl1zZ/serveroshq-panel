/**
 * database/migrations/2026_12_31_020000_add_agent_access_to_workflows.php: whether AI agents may
 * run a workflow (off, ask or auto), and on a run, which agent started it, why, and who approved it.
 *
 *   $table->string('agent_access', 8)->default('off')->after('enabled');   // on workflows
 *   $table->json('agent')->nullable()->after('trigger');                   // on workflow_runs
 *
 * Workflows made before agent access existed could already be run by agents (MCP, the API): they
 * ask first now rather than refusing, so nothing breaks. New ones start off.
 *
 * An install that ran the PHP migration already has the columns, so each is left alone (and so
 * is a database without the table). MySQL puts them where Laravel's `->after()` did; SQLite and
 * PostgreSQL add them at the end, as Laravel's grammars do there.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { compileColumn, type ColumnSpec, wrap } from './blueprint';
import { dialectOf } from './dialect';
import { WORKFLOW_RUNS_AGENT, WORKFLOWS_AGENT_ACCESS } from './laterColumns';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function add(db: Kysely<any>, table: string, column: ColumnSpec, after: string): Promise<boolean> {
    if (!(await hasTable(db, table)) || (await hasColumn(db, table, column.name))) return false;
    if (dialectOf(db) === 'mysql') {
        await sql.raw(`alter table ${wrap(table, 'mysql')} add ${compileColumn(column, 'mysql')} after ${wrap(after, 'mysql')}`).execute(db);
    } else {
        await addColumns(db, table, [column]);
    }

    return true;
}

export const addAgentAccessToWorkflows: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (await add(db, 'workflows', WORKFLOWS_AGENT_ACCESS, 'enabled')) {
            await db.updateTable('workflows').set({ agent_access: 'ask' }).execute();
        }
        await add(db, 'workflow_runs', WORKFLOW_RUNS_AGENT, 'trigger');
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'workflow_runs', WORKFLOW_RUNS_AGENT.name)) await dropColumns(db, 'workflow_runs', [WORKFLOW_RUNS_AGENT.name]);
        if (await hasColumn(db, 'workflows', WORKFLOWS_AGENT_ACCESS.name)) await dropColumns(db, 'workflows', [WORKFLOWS_AGENT_ACCESS.name]);
    },
};
