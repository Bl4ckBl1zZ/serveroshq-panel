/**
 * database/migrations/2026_12_31_010300_add_ceiling_to_workspace_scim_tokens.php: the access
 * whoever made a SCIM token had then (ScimCeiling). A token never gives or takes away more
 * than that. Tokens made before this have none stored and go by what their maker has now.
 *
 * A database without the workspace_scim_tokens table is left alone, and so is a column that
 * is already there (an install that ran the PHP migration).
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import type { ColumnSpec } from './blueprint';

export const WORKSPACE_SCIM_TOKENS_CEILING: ColumnSpec = { name: 'ceiling', type: 'json', nullable: true };

export const addCeilingToWorkspaceScimTokens: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'workspace_scim_tokens'))) return;
        if (!(await hasColumn(db, 'workspace_scim_tokens', 'ceiling'))) await addColumns(db, 'workspace_scim_tokens', [WORKSPACE_SCIM_TOKENS_CEILING]);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'workspace_scim_tokens'))) return;
        if (await hasColumn(db, 'workspace_scim_tokens', 'ceiling')) await dropColumns(db, 'workspace_scim_tokens', ['ceiling']);
    },
};
