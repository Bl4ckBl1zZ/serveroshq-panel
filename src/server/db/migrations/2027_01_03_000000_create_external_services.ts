/**
 * External services: what a workspace uses that doesn't run on one of its machines (a
 * managed database, object storage, an email API), and which services on its machines use
 * them. Not from the Laravel app: these tables are new in the port.
 *
 *   external_services       one per service, in a workspace. Where its status comes from is
 *                           worked out from monitor_id and integration_id, not stored.
 *   external_service_links  a service on a machine (by ServiceLabels.identity(), so a link
 *                           survives the container being made again) that uses one.
 *
 * A database without the workspaces and machines tables they point at is left alone, as the
 * other migrations after the baseline do.
 */
import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";
import { createTable, dropTableIfExists, hasTable } from "./alter";
import type { TableSpec } from "./blueprint";

export const EXTERNAL_SERVICES: TableSpec = {
    name: "external_services",
    columns: [
        { name: "id", type: "bigIncrements" },
        { name: "workspace_id", type: "bigInteger", unsigned: true },
        { name: "name", type: "string", length: 80 },
        { name: "kind", type: "string", length: 20 },
        { name: "provider", type: "string", length: 80, nullable: true },
        { name: "logo", type: "string", length: 60, nullable: true },
        { name: "icon_path", type: "string", length: 255, nullable: true },
        { name: "url", type: "string", length: 2048, nullable: true },
        { name: "notes", type: "text", nullable: true },
        {
            name: "monitor_id",
            type: "bigInteger",
            unsigned: true,
            nullable: true,
        },
        {
            name: "integration_id",
            type: "bigInteger",
            unsigned: true,
            nullable: true,
        },
        { name: "resource", type: "string", length: 255, nullable: true },
        {
            name: "created_by",
            type: "bigInteger",
            unsigned: true,
            nullable: true,
        },
        { name: "created_at", type: "timestamp", nullable: true },
        { name: "updated_at", type: "timestamp", nullable: true },
    ],
    indexes: [
        {
            name: "external_services_workspace_id_name_unique",
            columns: ["workspace_id", "name"],
            unique: true,
        },
    ],
    foreign: [
        {
            name: "external_services_workspace_id_foreign",
            columns: ["workspace_id"],
            on: "workspaces",
            references: ["id"],
            onDelete: "cascade",
        },
        {
            name: "external_services_monitor_id_foreign",
            columns: ["monitor_id"],
            on: "monitors",
            references: ["id"],
            onDelete: "set null",
        },
        {
            name: "external_services_integration_id_foreign",
            columns: ["integration_id"],
            on: "integrations",
            references: ["id"],
            onDelete: "set null",
        },
        {
            name: "external_services_created_by_foreign",
            columns: ["created_by"],
            on: "users",
            references: ["id"],
            onDelete: "set null",
        },
    ],
};

export const EXTERNAL_SERVICE_LINKS: TableSpec = {
    name: "external_service_links",
    columns: [
        { name: "id", type: "bigIncrements" },
        { name: "external_service_id", type: "bigInteger", unsigned: true },
        { name: "machine_id", type: "bigInteger", unsigned: true },
        { name: "service", type: "string", length: 255 },
        { name: "created_at", type: "timestamp", nullable: true },
        { name: "updated_at", type: "timestamp", nullable: true },
    ],
    indexes: [
        {
            name: "external_service_links_unique",
            columns: ["external_service_id", "machine_id", "service"],
            unique: true,
        },
        {
            name: "external_service_links_machine_id_service_index",
            columns: ["machine_id", "service"],
        },
    ],
    foreign: [
        {
            name: "external_service_links_external_service_id_foreign",
            columns: ["external_service_id"],
            on: "external_services",
            references: ["id"],
            onDelete: "cascade",
        },
        {
            name: "external_service_links_machine_id_foreign",
            columns: ["machine_id"],
            on: "machines",
            references: ["id"],
            onDelete: "cascade",
        },
    ],
};

export const createExternalServices: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (
            !(await hasTable(db, "workspaces")) ||
            !(await hasTable(db, "machines"))
        )
            return;
        if (!(await hasTable(db, "external_services")))
            await createTable(db, EXTERNAL_SERVICES);
        if (!(await hasTable(db, "external_service_links")))
            await createTable(db, EXTERNAL_SERVICE_LINKS);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        await dropTableIfExists(db, "external_service_links");
        await dropTableIfExists(db, "external_services");
    },
};
