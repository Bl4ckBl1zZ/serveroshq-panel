import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn } from './alter';
import { USERS_MARKETING_EMAILS_AT } from './laterColumns';

export const addMarketingEmailsAtToUsers: Migration = {
    async up(db) {
        if (!(await hasColumn(db, 'users', 'marketing_emails_at'))) await addColumns(db, 'users', [USERS_MARKETING_EMAILS_AT]);
    },
    async down(db) {
        if (await hasColumn(db, 'users', 'marketing_emails_at')) await dropColumns(db, 'users', ['marketing_emails_at']);
    },
};
