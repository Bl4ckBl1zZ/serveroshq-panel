/**
 * database/migrations/2026_12_31_010200_add_sessions_ended_at_to_users.php: when an account was
 * last signed out everywhere, in microseconds. Sessions that signed in before it are turned away
 * whatever the session driver, not only where sessions are rows (SessionCutoff). An install that
 * ran the PHP migration already has the column, so it's left alone.
 */
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn } from './alter';
import { USERS_SESSIONS_ENDED_AT } from './laterColumns';

export const addSessionsEndedAtToUsers: Migration = {
    async up(db) {
        if (await hasColumn(db, 'users', USERS_SESSIONS_ENDED_AT.name)) return;
        await addColumns(db, 'users', [USERS_SESSIONS_ENDED_AT]);
    },

    async down(db) {
        if (!(await hasColumn(db, 'users', USERS_SESSIONS_ENDED_AT.name))) return;
        await dropColumns(db, 'users', [USERS_SESSIONS_ENDED_AT.name]);
    },
};
