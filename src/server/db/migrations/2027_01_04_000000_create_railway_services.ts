/**
 * Railway services a workspace imported from its Railway integration. Each one is an external
 * service (external_services, with integration_id set to the Railway integration); this row
 * keeps Railway's ids for it and what the panel last learned from Railway. Not from the
 * Laravel app: the table is new in the port.
 *
 *   railway_services  one per imported service instance (a service in one environment of a
 *                     project). details, metrics and cost are what the last sync wrote.
 *
 * A database without the workspaces, integrations and external_services tables it points at
 * is left alone, as the other migrations after the baseline do.
 */
import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";
import { createTable, dropTableIfExists, hasTable } from "./alter";
import type { TableSpec } from "./blueprint";

export const RAILWAY_SERVICES: TableSpec = {
    name: "railway_services",
    columns: [
        { name: "id", type: "bigIncrements" },
        { name: "workspace_id", type: "bigInteger", unsigned: true },
        { name: "integration_id", type: "bigInteger", unsigned: true },
        { name: "external_service_id", type: "bigInteger", unsigned: true },
        {
            name: "railway_workspace_id",
            type: "string",
            length: 64,
            nullable: true,
        },
        { name: "project_id", type: "string", length: 64 },
        { name: "project_name", type: "string", length: 255 },
        { name: "environment_id", type: "string", length: 64 },
        { name: "environment_name", type: "string", length: 255 },
        { name: "service_id", type: "string", length: 64 },
        { name: "service_name", type: "string", length: 255 },
        { name: "details", type: "json", nullable: true },
        { name: "metrics", type: "json", nullable: true },
        { name: "cost", type: "json", nullable: true },
        { name: "sync_error", type: "text", nullable: true },
        { name: "synced_at", type: "timestamp", nullable: true },
        { name: "created_at", type: "timestamp", nullable: true },
        { name: "updated_at", type: "timestamp", nullable: true },
    ],
    indexes: [
        {
            name: "railway_services_external_service_id_unique",
            columns: ["external_service_id"],
            unique: true,
        },
        // Laravel's name for it (..._integration_id_environment_id_service_id_unique) is 64
        // characters, one more than PostgreSQL keeps.
        {
            name: "railway_services_instance_unique",
            columns: ["integration_id", "environment_id", "service_id"],
            unique: true,
        },
        {
            name: "railway_services_integration_id_project_id_index",
            columns: ["integration_id", "project_id"],
        },
    ],
    foreign: [
        {
            name: "railway_services_workspace_id_foreign",
            columns: ["workspace_id"],
            on: "workspaces",
            references: ["id"],
            onDelete: "cascade",
        },
        {
            name: "railway_services_integration_id_foreign",
            columns: ["integration_id"],
            on: "integrations",
            references: ["id"],
            onDelete: "cascade",
        },
        {
            name: "railway_services_external_service_id_foreign",
            columns: ["external_service_id"],
            on: "external_services",
            references: ["id"],
            onDelete: "cascade",
        },
    ],
};

export const createRailwayServices: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (
            !(await hasTable(db, "workspaces")) ||
            !(await hasTable(db, "integrations")) ||
            !(await hasTable(db, "external_services"))
        )
            return;
        if (!(await hasTable(db, "railway_services")))
            await createTable(db, RAILWAY_SERVICES);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        await dropTableIfExists(db, "railway_services");
    },
};
