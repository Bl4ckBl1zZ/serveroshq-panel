/** External services: what a workspace uses that doesn't run on its machines, and the services on its machines that use them. */
import { expect, test } from "vitest";
import { now } from "@/server/laravel/clock";
import { Activity } from "@/server/models/Activity";
import { ExternalService } from "@/server/models/ExternalService";
import { ExternalServiceLink } from "@/server/models/ExternalServiceLink";
import { Integration } from "@/server/models/Integration";
import type { Machine } from "@/server/models/Machine";
import { Monitor } from "@/server/models/Monitor";
import { RailwayService } from "@/server/models/RailwayService";
import { User } from "@/server/models/User";
import type { Workspace } from "@/server/models/Workspace";
import { ActivityLine } from "@/server/support/Activity/ActivityLine";
import { ExternalServices } from "@/server/support/ExternalServices/ExternalServices";
import { ReadmeFacts } from "@/server/support/Machines/Readme/ReadmeFacts";
import { ReadmeMarkdown } from "@/server/support/Machines/Readme/ReadmeMarkdown";
import { ReadmeWords } from "@/server/support/Machines/Readme/ReadmeWords";
import {
    MachineFactory,
    UserFactory,
    WorkspaceFactory,
} from "@tests/factories";
import { actingAs, mcpCall, mcpKey } from "@tests/harness";
import { withQueryLog } from "@tests/Support/logs/queryLog";

type Row = {
    id: number;
    name: string;
    status: string;
    source: string;
    links: {
        id: number;
        service: string;
        name: string;
        present: boolean;
        machine: { name: string };
    }[];
};

function inventory(redisKey = "docker:aaa111") {
    return {
        scanned_at: now().getTimestamp(),
        complete: true,
        services: [
            {
                key: "systemd:nginx.service",
                name: "nginx",
                kind: "proxy",
                manager: "systemd",
                status: "running",
                ports: [80, 443],
                confidence: 95,
                details: {},
            },
            {
                key: redisKey,
                name: "shop-redis-1",
                kind: "container",
                manager: "docker",
                status: "running",
                ports: [6379],
                confidence: 95,
                details: { image: "redis:7" },
            },
        ],
    };
}

async function setUp(): Promise<{
    workspace: Workspace;
    machine: Machine;
    owner: User;
    base: string;
}> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new()
        .for(workspace)
        .create({ name: "web-1" });
    await machine.forceFill({ inventory: inventory() }).save();
    const owner = (await workspace.related<User>("owner"))!;

    return {
        workspace,
        machine,
        owner,
        base: `${workspace.url()}/external-services`,
    };
}

const named = (name: string) =>
    ExternalService.query().where("name", name).sole();

test("an external service is added, changed and deleted, with activity", async () => {
    const { workspace, owner, base } = await setUp();

    (
        await actingAs(owner).post(base, {
            name: " Main database ",
            kind: "database",
            provider: "Example Cloud",
            logo: "mysql",
            url: "db.example.com:3306",
            notes: "",
        })
    ).assertRedirect();
    const service = await named("Main database");
    expect(service.toArray()).toMatchObject({
        workspace_id: workspace.id,
        kind: "database",
        provider: "Example Cloud",
        logo: "mysql",
        url: "db.example.com:3306",
        notes: null,
        created_by: owner.id,
    });
    expect(service.source()).toBe("placeholder");

    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            name: "Orders database",
            kind: "database",
            provider: "Example Cloud",
            logo: "mysql",
            url: "https://console.example.com",
            notes: "Primary in eu-west",
        })
    ).assertRedirect();
    expect((await service.fresh())!.toArray()).toMatchObject({
        name: "Orders database",
        url: "https://console.example.com",
        notes: "Primary in eu-west",
    });

    (await actingAs(owner).delete(`${base}/${service.id}`)).assertRedirect(
        `${workspace.url()}/services`,
    );
    expect(await ExternalService.query().count()).toBe(0);

    const actions = await Activity.query()
        .where("workspace_id", workspace.id)
        .orderBy("id")
        .get();
    expect(actions.map((a) => [a.action, a.subject])).toEqual([
        ["external_service.add", "Main database"],
        ["external_service.update", "Orders database"],
        ["external_service.remove", "Orders database"],
    ]);
    expect(ActivityLine.describe(actions[1], false)).toMatchObject({
        verb: "renamed an external service to",
        subject: "Orders database",
    });
});

test("saving without a change records nothing", async () => {
    const { owner, base } = await setUp();
    (
        await actingAs(owner).post(base, { name: "Bucket", kind: "storage" })
    ).assertRedirect();
    const service = await named("Bucket");

    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            name: "Bucket",
            kind: "storage",
        })
    ).assertRedirect();

    expect(
        await Activity.query()
            .where("action", "external_service.update")
            .count(),
    ).toBe(0);
});

test("a name is unique in the workspace, and the kind, logo and address are checked", async () => {
    const { owner, base } = await setUp();
    (
        await actingAs(owner).post(base, { name: "Bucket", kind: "storage" })
    ).assertRedirect();

    (
        await actingAs(owner).post(base, { name: "Bucket", kind: "storage" })
    ).assertSessionHasErrors("name");
    (
        await actingAs(owner).post(base, { name: "Other", kind: "spaceship" })
    ).assertSessionHasErrors("kind");
    (
        await actingAs(owner).post(base, {
            name: "Other",
            kind: "api",
            url: "not an address",
        })
    ).assertSessionHasErrors("url");
    (
        await actingAs(owner).post(base, {
            name: "Other",
            kind: "api",
            url: "javascript:alert(1)",
        })
    ).assertSessionHasErrors("url");
    (
        await actingAs(owner).post(base, {
            name: "Other",
            kind: "api",
            logo: "../x",
        })
    ).assertSessionHasErrors("logo");
    expect(await ExternalService.query().count()).toBe(1);

    // Another workspace can use the same name.
    const other = await WorkspaceFactory.new().create();
    const otherOwner = (await other.related<User>("owner"))!;
    (
        await actingAs(otherOwner).post(`${other.url()}/external-services`, {
            name: "Bucket",
            kind: "storage",
        })
    ).assertRedirect();
    expect(await ExternalService.query().count()).toBe(2);
});

test("a database keeps a host, port, username and an encrypted password, which is never sent back", async () => {
    const { owner, base } = await setUp();
    (
        await actingAs(owner).post(base, {
            name: "Orders",
            kind: "database",
            host: "10.0.0.5",
            port: "5432",
            username: "app",
            password: " s3cret pass ",
            // Not for a database: left out.
            access_key: "AKIA",
            secret_key: "nope",
        })
    ).assertRedirect();
    const service = await named("Orders");
    expect(service.getAttributes()).toMatchObject({
        host: "10.0.0.5",
        port: 5432,
        username: "app",
        access_key: null,
        secret_key: null,
    });
    expect(service.password).toBe(" s3cret pass ");
    expect(String(service.getAttributes().password)).not.toContain("s3cret");
    for (const column of ["username", "password", "access_key", "secret_key"])
        expect(service.toArray()).not.toHaveProperty(column);

    const page = (await actingAs(owner).get(`${base}/${service.id}`))
        .assertOk()
        .assertDontSee("s3cret");
    expect(page.inertiaProps("login")).toEqual({
        username: "app",
        accessKey: null,
        password: true,
        secretKey: false,
    });
    expect(page.inertiaProps("service")).toMatchObject({
        host: "10.0.0.5",
        port: 5432,
    });

    const save = (data: Record<string, unknown>) =>
        actingAs(owner).put(`${base}/${service.id}`, {
            name: "Orders",
            kind: "database",
            host: "10.0.0.5",
            port: "5432",
            username: "app",
            ...data,
        });
    const fresh = async () => (await service.fresh())!;

    // A blank password, or only spaces, keeps the saved one.
    (await save({ password: "" })).assertRedirect();
    (await save({ password: "   " })).assertRedirect();
    expect((await fresh()).password).toBe(" s3cret pass ");
    (await save({ password: "new one" })).assertRedirect();
    expect((await fresh()).password).toBe("new one");
    (await save({ clear_password: true })).assertRedirect();
    expect((await fresh()).password).toBeNull();

    // A kind that doesn't ask for them clears them.
    (await save({ password: "again" })).assertRedirect();
    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            name: "Orders",
            kind: "api",
            host: "10.0.0.5",
            password: "ignored",
        })
    ).assertRedirect();
    expect((await fresh()).getAttributes()).toMatchObject({
        host: null,
        port: null,
        username: null,
        password: null,
    });
});

test("changing only the password is recorded, and saving the same one again isn’t", async () => {
    const { owner, base } = await setUp();
    const fields = {
        name: "Orders",
        kind: "database",
        host: "10.0.0.5",
        username: "app",
    };
    (
        await actingAs(owner).post(base, { ...fields, password: "one" })
    ).assertRedirect();
    const service = await named("Orders");
    const updates = () =>
        Activity.query().where("action", "external_service.update").count();

    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            ...fields,
            password: "one",
        })
    ).assertRedirect();
    expect(await updates()).toBe(0);

    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            ...fields,
            password: "two",
        })
    ).assertRedirect();
    expect(await updates()).toBe(1);
    expect((await service.fresh())!.password).toBe("two");
});

test("storage keeps an access key and an encrypted secret key", async () => {
    const { owner, base } = await setUp();
    (
        await actingAs(owner).post(base, {
            name: "Bucket",
            kind: "storage",
            url: "https://example.r2.cloudflarestorage.com",
            access_key: " AKIAEXAMPLE ",
            secret_key: "wJalrXUtnFEMI",
            host: "10.0.0.5",
            password: "nope",
        })
    ).assertRedirect();
    const service = await named("Bucket");
    expect(service.getAttributes()).toMatchObject({
        url: "https://example.r2.cloudflarestorage.com",
        access_key: "AKIAEXAMPLE",
        host: null,
        password: null,
    });
    expect(service.secret_key).toBe("wJalrXUtnFEMI");
    expect(String(service.getAttributes().secret_key)).not.toContain(
        "wJalrXUtnFEMI",
    );

    (await actingAs(owner).get(`${base}/${service.id}`))
        .assertOk()
        .assertDontSee("wJalrXUtnFEMI")
        .assertInertia((p) =>
            p
                .where("login.accessKey", "AKIAEXAMPLE")
                .where("login.secretKey", true),
        );

    const fresh = async () => (await service.fresh())!;
    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            name: "Bucket",
            kind: "storage",
            access_key: "AKIAOTHER",
            secret_key: "",
        })
    ).assertRedirect();
    expect((await fresh()).access_key).toBe("AKIAOTHER");
    expect((await fresh()).secret_key).toBe("wJalrXUtnFEMI");

    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            name: "Bucket",
            kind: "storage",
            access_key: "AKIAOTHER",
            clear_secret_key: "1",
        })
    ).assertRedirect();
    expect((await fresh()).secret_key).toBeNull();

    // A database doesn't use keys: changing to one clears them.
    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            name: "Bucket",
            kind: "storage",
            access_key: "AKIAOTHER",
            secret_key: "wJalrXUtnFEMI",
        })
    ).assertRedirect();
    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            name: "Bucket",
            kind: "database",
            access_key: "AKIAOTHER",
        })
    ).assertRedirect();
    expect((await fresh()).getAttributes()).toMatchObject({
        access_key: null,
        secret_key: null,
    });
});

test("the host and port are checked, and a secret key isn’t flashed back with the errors", async () => {
    const { owner, base } = await setUp();
    const add = (data: Record<string, unknown>) =>
        actingAs(owner).post(base, { name: "DB", kind: "database", ...data });

    for (const host of [
        "db.example.com:5432",
        "db:5432",
        ":",
        "https://db.example.com",
        "-db",
    ])
        (await add({ host })).assertSessionHasErrors("host");
    for (const port of [true, "0", "65536", "05432", "abc", "1.5"])
        (await add({ port })).assertSessionHasErrors("port");
    expect(await ExternalService.query().count()).toBe(0);

    const failed = (
        await actingAs(owner).post(base, {
            name: "",
            kind: "storage",
            secret_key: "wJalrXUtnFEMI",
        })
    ).assertSessionHasErrors("name");
    expect(failed.session!.hasOldInput("kind")).toBe(true);
    expect(failed.session!.hasOldInput("secret_key")).toBe(false);

    for (const [name, host] of [
        ["IPv6", "2001:db8::1"],
        ["Compose", "my_db"],
        ["Rooted", "db.example.com."],
    ]) {
        (await add({ name, host, port: "5432" })).assertRedirect();
        expect((await named(name)).getAttributes()).toMatchObject({
            host,
            port: 5432,
        });
    }
});

test("a sign-in field the kind doesn’t show can’t fail the form", async () => {
    const { owner, base } = await setUp();
    (
        await actingAs(owner).post(base, {
            name: "API",
            kind: "api",
            host: "https://not-a-host",
            port: "0",
            secret_key: "x".repeat(2000),
        })
    )
        .assertRedirect()
        .assertSessionHasNoErrors();
    expect((await named("API")).getAttributes()).toMatchObject({
        host: null,
        port: null,
        secret_key: null,
    });
});

test("secrets never reach the Services page, the machine page or MCP’s list", async () => {
    const { workspace, machine, owner, base } = await setUp();
    (
        await actingAs(owner).post(base, {
            name: "Orders",
            kind: "database",
            host: "10.0.0.5",
            username: "app",
            password: "s3cret",
        })
    ).assertRedirect();
    (
        await actingAs(owner).post(base, {
            name: "Bucket",
            kind: "storage",
            access_key: "AKIAEXAMPLE",
            secret_key: "wJalrXUtnFEMI",
        })
    ).assertRedirect();
    const orders = await named("Orders");
    await ExternalServiceLink.forceCreate({
        external_service_id: orders.id,
        machine_id: machine.id,
        service: "container:shop-redis-1",
    });

    for (const url of [
        `${workspace.url()}/services`,
        `${workspace.url()}/machines/${machine.id}`,
    ])
        (await actingAs(owner).get(url))
            .assertOk()
            .assertDontSee("s3cret")
            .assertDontSee("wJalrXUtnFEMI");

    const key = await mcpKey(workspace);
    const list = JSON.stringify(
        (await mcpCall(workspace, key, "list_external_services")).data,
    );
    expect(list).toContain("10.0.0.5");
    expect(list).not.toContain("s3cret");
    expect(list).not.toContain("wJalrXUtnFEMI");
});

test("someone who can’t manage machines sees external services but can’t change them", async () => {
    const { workspace, owner, base } = await setUp();
    (
        await actingAs(owner).post(base, {
            name: "Bucket",
            kind: "storage",
            access_key: "AKIAVIEWERSEESNOT",
        })
    ).assertRedirect();
    const service = await named("Bucket");
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: "viewer" });

    (await actingAs(viewer).get(`${workspace.url()}/services`))
        .assertOk()
        .assertDontSee("AKIAVIEWERSEESNOT")
        .assertInertia((page) => page.where("externals.0.name", "Bucket"));
    (await actingAs(viewer).get(`${base}/${service.id}`))
        .assertOk()
        .assertDontSee("AKIAVIEWERSEESNOT")
        .assertInertia((page) =>
            page
                .component("workspace/ExternalServiceShow")
                .where("service.name", "Bucket")
                .where("login", null),
        );

    (
        await actingAs(viewer).post(base, { name: "Other", kind: "api" })
    ).assertForbidden();
    (
        await actingAs(viewer).put(`${base}/${service.id}`, {
            name: "Renamed",
            kind: "api",
        })
    ).assertForbidden();
    (await actingAs(viewer).delete(`${base}/${service.id}`)).assertForbidden();
    expect((await service.fresh())!.name).toBe("Bucket");
});

test("another workspace’s external service is not found", async () => {
    const { workspace, owner } = await setUp();
    const other = await WorkspaceFactory.new().create();
    const theirs = await ExternalService.forceCreate({
        workspace_id: other.id,
        name: "Theirs",
        kind: "api",
    });

    (
        await actingAs(owner).get(
            `${workspace.url()}/external-services/${theirs.id}`,
        )
    ).assertNotFound();
    (
        await actingAs(owner).put(
            `${workspace.url()}/external-services/${theirs.id}`,
            { name: "Mine", kind: "api" },
        )
    ).assertNotFound();
    (
        await actingAs(owner).delete(
            `${workspace.url()}/external-services/${theirs.id}`,
        )
    ).assertNotFound();
    expect((await theirs.fresh())!.name).toBe("Theirs");
});

test("a service on a machine is linked by its identity, so the link survives the container being made again", async () => {
    const { workspace, machine, owner, base } = await setUp();
    (
        await actingAs(owner).post(base, {
            name: "Cache",
            kind: "database",
            provider: "Example Cloud",
        })
    ).assertRedirect();
    const cache = await named("Cache");

    (
        await actingAs(owner).post(`${base}/${cache.id}/links`, {
            machine_id: machine.id,
            service: "container:shop-redis-1",
        })
    ).assertRedirect();
    // Linking twice does nothing.
    (
        await actingAs(owner).post(`${base}/${cache.id}/links`, {
            machine_id: machine.id,
            service: "container:shop-redis-1",
        })
    ).assertRedirect();
    expect(await ExternalServiceLink.query().count()).toBe(1);

    // The container is made again: a new key, the same name.
    await machine.forceFill({ inventory: inventory("docker:ccc333") }).save();
    const [row] = (await ExternalServices.rows(workspace)) as unknown as Row[];
    expect(row.links).toMatchObject([
        {
            service: "container:shop-redis-1",
            name: "shop-redis-1",
            present: true,
            machine: { name: "web-1" },
        },
    ]);

    // It shows on the machine's page, and only there.
    const props = (
        await actingAs(owner).get(`${workspace.url()}/machines/${machine.id}`)
    )
        .assertOk()
        .inertiaProps("externalServices") as {
        linked: Row[];
        options: unknown[];
        services: { id: string }[];
    };
    expect(props.linked.map((r) => r.name)).toEqual(["Cache"]);
    expect(props.services.map((s) => s.id)).toEqual([
        "systemd:nginx.service",
        "container:shop-redis-1",
    ]);
    const second = await MachineFactory.new()
        .for(workspace)
        .create({ name: "web-2" });
    expect(
        (
            (
                await actingAs(owner).get(
                    `${workspace.url()}/machines/${second.id}`,
                )
            ).inertiaProps("externalServices") as { linked: Row[] }
        ).linked,
    ).toEqual([]);

    const link = await ExternalServiceLink.query().sole();
    (
        await actingAs(owner).delete(`${base}/${cache.id}/links/${link.id}`)
    ).assertRedirect();
    expect(await ExternalServiceLink.query().count()).toBe(0);

    const actions = await Activity.query()
        .where("action", "like", "external_service.%link")
        .orderBy("id")
        .get();
    expect(
        actions.map((a) => [
            a.action,
            a.subject,
            a.machine_id,
            (a.meta as Record<string, unknown>).service,
        ]),
    ).toEqual([
        ["external_service.link", "Cache", machine.id, "shop-redis-1"],
        ["external_service.unlink", "Cache", machine.id, "shop-redis-1"],
    ]);
    expect(ActivityLine.describe(actions[0], false)).toMatchObject({
        verb: "linked the external service",
        subject: "Cache",
        after: "to shop-redis-1",
    });
});

test("only a service the machine runs can be linked", async () => {
    const { workspace, machine, owner, base } = await setUp();
    (
        await actingAs(owner).post(base, { name: "Cache", kind: "database" })
    ).assertRedirect();
    const cache = await named("Cache");
    const elsewhere = await MachineFactory.new()
        .for(await WorkspaceFactory.new().create())
        .create();

    (
        await actingAs(owner).post(`${base}/${cache.id}/links`, {
            machine_id: machine.id,
            service: "container:nope",
        })
    ).assertSessionHasErrors("service");
    (
        await actingAs(owner).post(`${base}/${cache.id}/links`, {
            machine_id: elsewhere.id,
            service: "container:shop-redis-1",
        })
    ).assertSessionHasErrors("machine_id");
    (
        await actingAs(owner).put(
            `${workspace.url()}/machines/${machine.id}/external-links`,
            { service: "container:nope", external_services: [cache.id] },
        )
    ).assertSessionHasErrors("service");
    expect(await ExternalServiceLink.query().count()).toBe(0);
});

test("the readme’s dialog sets every external service one service uses", async () => {
    const { workspace, machine, owner, base } = await setUp();
    (
        await actingAs(owner).post(base, { name: "Cache", kind: "database" })
    ).assertRedirect();
    (
        await actingAs(owner).post(base, { name: "Bucket", kind: "storage" })
    ).assertRedirect();
    const [cache, bucket] = [await named("Cache"), await named("Bucket")];
    const theirs = await ExternalService.forceCreate({
        workspace_id: (await WorkspaceFactory.new().create()).id,
        name: "Theirs",
        kind: "api",
    });
    const sync = (ids: number[]) =>
        actingAs(owner).put(
            `${workspace.url()}/machines/${machine.id}/external-links`,
            { service: "container:shop-redis-1", external_services: ids },
        );

    (await sync([cache.id, bucket.id])).assertRedirect();
    expect(
        (
            await ExternalServiceLink.query()
                .orderBy("external_service_id")
                .pluck<number>("external_service_id")
        ).sort(),
    ).toEqual([cache.id, bucket.id].sort());

    (await sync([bucket.id])).assertRedirect();
    expect(
        await ExternalServiceLink.query().pluck<number>("external_service_id"),
    ).toEqual([bucket.id]);

    (await sync([theirs.id])).assertSessionHasErrors("external_services.0");

    // A service that went away can still lose its links.
    await machine
        .forceFill({ inventory: { ...inventory(), services: [] } })
        .save();
    (await sync([])).assertRedirect();
    expect(await ExternalServiceLink.query().count()).toBe(0);
    expect(
        await Activity.query().where("action", "external_service.link").count(),
    ).toBe(2);
    expect(
        await Activity.query()
            .where("action", "external_service.unlink")
            .count(),
    ).toBe(2);
});

test("deleting an external service or a machine takes its links with it", async () => {
    const { workspace, machine, owner, base } = await setUp();
    (
        await actingAs(owner).post(base, { name: "Cache", kind: "database" })
    ).assertRedirect();
    (
        await actingAs(owner).post(base, { name: "Bucket", kind: "storage" })
    ).assertRedirect();
    const [cache, bucket] = [await named("Cache"), await named("Bucket")];
    await ExternalServiceLink.forceCreate({
        external_service_id: cache.id,
        machine_id: machine.id,
        service: "container:shop-redis-1",
    });
    await ExternalServiceLink.forceCreate({
        external_service_id: bucket.id,
        machine_id: machine.id,
        service: "systemd:nginx.service",
    });

    (await actingAs(owner).delete(`${base}/${cache.id}`)).assertRedirect(
        `${workspace.url()}/services`,
    );
    expect(
        await ExternalServiceLink.query().pluck<number>("external_service_id"),
    ).toEqual([bucket.id]);

    await machine.delete();
    expect(await ExternalServiceLink.query().count()).toBe(0);
    expect(await ExternalService.query().count()).toBe(1);
});

test("the status follows a monitor when one is attached", async () => {
    const { workspace } = await setUp();
    const service = await ExternalService.forceCreate({
        workspace_id: workspace.id,
        name: "API",
        kind: "api",
    });
    expect(await ExternalServices.status(service)).toBe("unknown");

    const monitor = await Monitor.forceCreate({
        workspace_id: workspace.id,
        name: "API",
        type: "http",
        url: "https://api.example.com",
        status: "down",
    });
    await service.forceFill({ monitor_id: monitor.id }).save();
    expect(service.source()).toBe("monitored");
    expect(await ExternalServices.status(service)).toBe("down");

    await monitor.forceFill({ paused: true }).save();
    expect(await ExternalServices.status((await service.fresh())!)).toBe(
        "paused",
    );
});

async function fromRailway(
    workspace: Workspace,
    name: string,
    row: Record<string, unknown> = {},
): Promise<{ service: ExternalService; railway: RailwayService }> {
    const integration =
        (await Integration.query()
            .where("workspace_id", workspace.id)
            .where("provider", "railway")
            .first()) ??
        (await Integration.forceCreate({
            workspace_id: workspace.id,
            provider: "railway",
            label: "Railway",
            credentials: { token: "t" },
            fingerprint: "f",
        }));
    const service = await ExternalService.forceCreate({
        workspace_id: workspace.id,
        integration_id: integration.id,
        name,
        kind: "app",
        provider: "Railway",
        logo: "railway",
    });
    const railway = await RailwayService.forceCreate({
        workspace_id: workspace.id,
        integration_id: integration.id,
        external_service_id: service.id,
        project_id: "prj-shop",
        project_name: "shop",
        environment_id: "env-shop-prod",
        environment_name: "production",
        service_id: `svc-${name}`,
        service_name: name,
        details: null,
        ...row,
    });

    return { service, railway };
}

test("a service imported from Railway shows the status its last sync saved, unless a monitor is attached", async () => {
    const { workspace } = await setUp();
    const { service, railway } = await fromRailway(workspace, "web");
    const status = async (details: Record<string, unknown> | null) => {
        await railway.forceFill({ details }).save();

        return ExternalServices.status((await service.fresh())!);
    };

    expect(service.source()).toBe("integrated");
    // Not synced yet, or a status the panel doesn't know.
    expect(await status(null)).toBe("unknown");
    expect(await status({ status: "crashed" })).toBe("unknown");
    expect(await status({ status: "down" })).toBe("down");
    expect(await status({ status: "pending" })).toBe("pending");

    const monitor = await Monitor.forceCreate({
        workspace_id: workspace.id,
        name: "web",
        type: "http",
        url: "https://web.example.com",
        status: "down",
    });
    await service.forceFill({ monitor_id: monitor.id }).save();
    expect(await status({ status: "up" })).toBe("down");
});

test("the list reads each Railway service’s status, CPU, memory and cost in one query, and both pages send them", async () => {
    const { workspace, owner } = await setUp();
    await fromRailway(workspace, "web", {
        details: { status: "up" },
        metrics: {
            cpu: 0.25,
            cpuLimit: 8,
            memoryGb: 0.5,
            memoryLimitGb: 8,
            diskGb: null,
            networkRxGb: 0.1,
            networkTxGb: 0.2,
            at: "2026-12-05T09:58:00+00:00",
        },
        cost: { amount: 1.23, at: "2026-12-05T09:00:00+00:00", period: null },
    });
    // Imported, not synced yet.
    await fromRailway(workspace, "worker", { details: { status: "paused" } });
    await ExternalService.forceCreate({
        workspace_id: workspace.id,
        name: "Bucket",
        kind: "storage",
    });

    const { result, queries } = await withQueryLog(() =>
        ExternalServices.rows(workspace),
    );

    const place = { project: "shop", environment: "production" };
    const web = {
        cpu: 0.25,
        cpuLimit: 8,
        memoryBytes: 512 * 1024 ** 2,
        memoryLimitBytes: 8 * 1024 ** 3,
        cost: 1.23,
        at: "2026-12-05T09:58:00+00:00",
        ...place,
    };
    expect(result.map((row) => [row.name, row.status, row.railway])).toEqual([
        ["Bucket", "unknown", null],
        ["web", "up", web],
        [
            "worker",
            "paused",
            {
                cpu: null,
                cpuLimit: null,
                memoryBytes: null,
                memoryLimitBytes: null,
                cost: null,
                at: null,
                ...place,
            },
        ],
    ]);
    expect(
        queries.filter((query) => query.includes('"railway_services"')),
    ).toHaveLength(1);

    const externals = (await actingAs(owner).get(`${workspace.url()}/services`))
        .assertOk()
        .inertiaProps("externals") as { name: string; railway: unknown }[];
    expect(externals.find((row) => row.name === "web")?.railway).toEqual(web);
    expect((await ExternalServices.detail(await named("web"))).railway).toEqual(
        web,
    );
});

test("only a database, storage or an API can be added, in the panel and over MCP", async () => {
    const { workspace, owner, base } = await setUp();
    for (const kind of ["app", "cache", "queue", "email", "auth", "cdn", "other"])
        (
            await actingAs(owner).post(base, { name: `A ${kind}`, kind })
        ).assertSessionHasErrors({ kind: "Add a database, storage or an API." });
    expect(await ExternalService.query().count()).toBe(0);

    const key = await mcpKey(workspace);
    expect(
        (
            await mcpCall(workspace, key, "create_external_service", {
                name: "Mail",
                kind: "email",
            })
        ).error,
    ).toBe(true);
    expect(await ExternalService.query().count()).toBe(0);

    const created = await mcpCall(workspace, key, "create_external_service", {
        name: "Payments",
        kind: "api",
    });
    expect(created.error).toBe(false);
    expect(created.data).toMatchObject({
        externalService: { name: "Payments", kind: "api" },
    });
});

test("a service with a kind that can't be added any more keeps it when it's changed", async () => {
    const { workspace, owner, base } = await setUp();
    const service = await ExternalService.forceCreate({
        workspace_id: workspace.id,
        name: "Web",
        kind: "app",
        provider: "Railway",
    });
    const other = await ExternalService.forceCreate({
        workspace_id: workspace.id,
        name: "Mail",
        kind: "email",
    });

    // The edit dialog offers the kinds that can be added and the service's own.
    expect(
        (await actingAs(owner).get(`${base}/${service.id}`))
            .assertOk()
            .inertiaProps("kinds"),
    ).toEqual(["database", "storage", "api", "app"]);

    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            name: "Web app",
            kind: "app",
        })
    )
        .assertRedirect()
        .assertSessionHasNoErrors();
    expect((await service.fresh())!.getAttributes()).toMatchObject({
        name: "Web app",
        kind: "app",
    });

    // Another dropped kind isn't, and neither is one it moves away from.
    (
        await actingAs(owner).put(`${base}/${service.id}`, {
            name: "Web app",
            kind: "email",
        })
    ).assertSessionHasErrors("kind");
    (
        await actingAs(owner).put(`${base}/${other.id}`, {
            name: "Mail",
            kind: "api",
        })
    ).assertRedirect();
    (
        await actingAs(owner).put(`${base}/${other.id}`, {
            name: "Mail",
            kind: "email",
        })
    ).assertSessionHasErrors("kind");

    // MCP keeps it too when the kind isn't given.
    const key = await mcpKey(workspace);
    const updated = await mcpCall(workspace, key, "update_external_service", {
        external_service: service.id,
        notes: "Imported",
    });
    expect(updated.error).toBe(false);
    expect((await service.fresh())!.kind).toBe("app");
});

test("the readme draws a linked external service on the right of the wiring, and the markdown lists it", async () => {
    const { workspace, machine } = await setUp();
    const cache = await ExternalService.forceCreate({
        workspace_id: workspace.id,
        name: "Cache",
        kind: "cache",
        provider: "Example Cloud",
    });
    const bucket = await ExternalService.forceCreate({
        workspace_id: workspace.id,
        name: "Bucket",
        kind: "storage",
    });
    await ExternalServiceLink.forceCreate({
        external_service_id: cache.id,
        machine_id: machine.id,
        service: "container:shop-redis-1",
    });
    await ExternalServiceLink.forceCreate({
        external_service_id: bucket.id,
        machine_id: machine.id,
        service: "container:shop-redis-1",
    });
    // A link for a service that isn't running is left out.
    await ExternalServiceLink.forceCreate({
        external_service_id: bucket.id,
        machine_id: machine.id,
        service: "container:gone",
    });

    const facts = await new ReadmeFacts().build(
        (await machine.fresh()) as Machine,
    );
    const outside = facts.wiring.deps.filter((d) => d.external !== undefined);
    expect(
        outside.map((d) => [
            d.id,
            d.name,
            d.machine,
            d.external!.provider,
            d.external!.kind,
        ]),
    ).toEqual([
        [`external:${bucket.id}`, "Bucket", null, null, "storage"],
        [`external:${cache.id}`, "Cache", null, "Example Cloud", "cache"],
    ]);

    const words = ReadmeWords.panel(facts);
    expect(words.wiring).toContain("Outside your machines they use");
    const markdown = ReadmeMarkdown.render(facts, words, null);
    expect(markdown).toContain("Bucket (outside your machines)");
    expect(markdown).toContain("Cache (Example Cloud, outside your machines)");
});

test("the Services page lists external services after the machines’ services", async () => {
    const { workspace, owner, machine } = await setUp();
    const cache = await ExternalService.forceCreate({
        workspace_id: workspace.id,
        name: "Cache",
        kind: "cache",
    });
    await ExternalServiceLink.forceCreate({
        external_service_id: cache.id,
        machine_id: machine.id,
        service: "container:shop-redis-1",
    });

    const externals = (await actingAs(owner).get(`${workspace.url()}/services`))
        .assertOk()
        .inertiaProps("externals") as Row[];
    expect(externals).toMatchObject([
        {
            id: cache.id,
            name: "Cache",
            status: "unknown",
            source: "placeholder",
            links: [{ name: "shop-redis-1", present: true }],
        },
    ]);
});

test("MCP lists, adds, links, unlinks, changes and deletes external services", async () => {
    const { workspace, machine } = await setUp();
    const key = await mcpKey(workspace);

    const created = await mcpCall(workspace, key, "create_external_service", {
        name: "Orders DB",
        kind: "database",
        provider: "Example Cloud",
    });
    expect(created.error).toBe(false);
    const id = (created.data as { externalService: { id: number } })
        .externalService.id;

    const linked = await mcpCall(workspace, key, "link_external_service", {
        external_service: "orders db",
        machine: "web-1",
        service: "shop-redis-1",
    });
    expect(linked.data).toMatchObject({
        changed: true,
        externalService: {
            usedBy: [
                {
                    machine: { name: "web-1" },
                    service: "shop-redis-1",
                    key: "container:shop-redis-1",
                    runningNow: true,
                },
            ],
        },
    });
    expect(
        (
            await mcpCall(workspace, key, "link_external_service", {
                external_service: id,
                machine: machine.id,
                service: "container:shop-redis-1",
            })
        ).data,
    ).toMatchObject({ changed: false });

    const list = await mcpCall(workspace, key, "list_external_services");
    expect(list.data).toMatchObject({
        externalServices: [
            { id, name: "Orders DB", status: "unknown", source: "placeholder" },
        ],
    });

    const got = await mcpCall(workspace, key, "get_external_service", {
        external_service: id,
    });
    const link = (
        got.data as { externalService: { usedBy: { link: number }[] } }
    ).externalService.usedBy[0].link;
    expect(
        (
            await mcpCall(workspace, key, "unlink_external_service", {
                external_service: id,
                link,
            })
        ).data,
    ).toMatchObject({ externalService: { usedBy: [] } });

    const updated = await mcpCall(workspace, key, "update_external_service", {
        external_service: id,
        name: "Orders",
        provider: "",
    });
    expect(updated.data).toMatchObject({
        changed: true,
        externalService: { name: "Orders", provider: null, kind: "database" },
    });
    expect(
        (
            await mcpCall(workspace, key, "update_external_service", {
                external_service: id,
                url: "nope nope",
            })
        ).error,
    ).toBe(true);

    expect(
        (
            await mcpCall(workspace, key, "delete_external_service", {
                external_service: id,
                confirm: "Wrong",
            })
        ).error,
    ).toBe(true);
    expect(
        (
            await mcpCall(workspace, key, "delete_external_service", {
                external_service: id,
                confirm: "Orders",
            })
        ).error,
    ).toBe(false);
    expect(await ExternalService.query().count()).toBe(0);

    const vias = (
        await Activity.query()
            .where("workspace_id", workspace.id)
            .where("action", "like", "external_service.%")
            .get()
    ).map((a) => (a.meta as Record<string, unknown>).via);
    expect(vias.length).toBe(5);
    expect(new Set(vias)).toEqual(new Set(["mcp"]));
});

test("MCP shows the host and port but never the password, and keeps the sign-in while the kind still uses it", async () => {
    const { workspace } = await setUp();
    const key = await mcpKey(workspace);
    // A cache from before only databases could be added.
    const service = await ExternalService.forceCreate({
        workspace_id: workspace.id,
        name: "Orders",
        kind: "cache",
        host: "10.0.0.5",
        port: 5432,
        username: "app",
        password: "s3cret",
    });

    const got = await mcpCall(workspace, key, "get_external_service", {
        external_service: service.id,
    });
    expect(got.data).toMatchObject({
        externalService: { host: "10.0.0.5", port: 5432 },
    });
    expect(JSON.stringify(got.data)).not.toContain("s3cret");

    const update = async (args: Record<string, unknown>) =>
        (
            await mcpCall(workspace, key, "update_external_service", {
                external_service: service.id,
                ...args,
            })
        ).data;

    // The kept sign-in isn't a change.
    expect(await update({ provider: "" })).toMatchObject({
        changed: false,
        signInRemoved: false,
    });

    expect(await update({ kind: "database" })).toMatchObject({
        changed: true,
        signInRemoved: false,
    });
    const kept = (await service.fresh())!;
    expect(kept.getAttributes()).toMatchObject({
        kind: "database",
        host: "10.0.0.5",
        port: 5432,
        username: "app",
    });
    expect(kept.password).toBe("s3cret");

    expect(await update({ kind: "api" })).toMatchObject({
        changed: true,
        signInRemoved: true,
    });
    expect((await service.fresh())!.getAttributes()).toMatchObject({
        kind: "api",
        host: null,
        port: null,
        username: null,
        password: null,
    });
});

test("MCP needs a key that can make changes to change external services", async () => {
    const { workspace } = await setUp();
    const key = await mcpKey(workspace, null, ["workspace:read"]);

    expect(
        (await mcpCall(workspace, key, "list_external_services")).error,
    ).toBe(false);
    expect(
        (
            await mcpCall(workspace, key, "create_external_service", {
                name: "X",
                kind: "api",
            })
        ).error,
    ).toBe(true);
    expect(await ExternalService.query().count()).toBe(0);
});
