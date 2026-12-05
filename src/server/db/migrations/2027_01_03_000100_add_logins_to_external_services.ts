/**
 * How to sign in to an external service (ExternalService.loginKind() says which kinds keep
 * which columns). Not from the Laravel app. The password and the secret key are stored
 * encrypted by the model's casts.
 *
 * A database without the external_services table is left alone, and so is a column that is
 * already there.
 */
import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";
import { addColumns, dropColumns, hasColumn, hasTable } from "./alter";
import type { ColumnSpec } from "./blueprint";

export const EXTERNAL_SERVICE_LOGINS: ColumnSpec[] = [
    { name: "host", type: "string", length: 255, nullable: true },
    { name: "port", type: "integer", unsigned: true, nullable: true },
    { name: "username", type: "string", length: 255, nullable: true },
    { name: "password", type: "text", nullable: true },
    { name: "access_key", type: "string", length: 255, nullable: true },
    { name: "secret_key", type: "text", nullable: true },
];

export const addLoginsToExternalServices: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, "external_services"))) return;
        for (const column of EXTERNAL_SERVICE_LOGINS) {
            if (!(await hasColumn(db, "external_services", column.name)))
                await addColumns(db, "external_services", [column]);
        }
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, "external_services"))) return;
        for (const column of [...EXTERNAL_SERVICE_LOGINS].reverse()) {
            if (await hasColumn(db, "external_services", column.name))
                await dropColumns(db, "external_services", [column.name]);
        }
    },
};
