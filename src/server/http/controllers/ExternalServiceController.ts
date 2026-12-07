/**
 * App\Http\Controllers\ExternalServiceController: services a workspace uses that don't run on
 * one of its machines. New in the port. They show in Services and in a machine readme's wiring.
 *
 *   show         GET    {workspace}/external-services/{externalService}
 *   store        POST   {workspace}/external-services                         #[Audited]
 *   update       PUT    {workspace}/external-services/{externalService}       #[Audited]
 *   destroy      DELETE {workspace}/external-services/{externalService}       #[Audited]
 *   updateIcon   POST   {workspace}/external-services/{externalService}/icon  #[NotAudited]
 *   destroyIcon  DELETE {workspace}/external-services/{externalService}/icon  #[NotAudited]
 */
import { Gate } from "@/server/auth/gate";
import { Str } from "@/server/laravel/str";
import { inspectFile } from "@/server/laravel/validation/files";
import { Activity } from "@/server/models/Activity";
import { ExternalService } from "@/server/models/ExternalService";
import type { RailwayService } from "@/server/models/RailwayService";
import type { User } from "@/server/models/User";
import type { Workspace } from "@/server/models/Workspace";
import { Storage } from "@/server/storage";
import {
    Audited,
    NotAudited,
    type ControllerAudit,
} from "@/server/support/Audit/AuditCoverage";
import { AuditContext } from "@/server/support/Audit/AuditContext";
import { ExternalServices } from "@/server/support/ExternalServices/ExternalServices";
import { RailwayServicePage } from "@/server/support/Integrations/Railway/RailwayServicePage";
import { Inertia, inertia, type Props } from "../inertia";
import { back, toRoute } from "../redirect";
import type { Request } from "../Request";
import { abortUnless } from "../responses";
import type { Handler } from "../types";

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    destroy: Audited,
    updateIcon: NotAudited("Cosmetic"),
    destroyIcon: NotAudited("Cosmetic"),
};

function own(workspace: Workspace, service: ExternalService): void {
    abortUnless(service.workspace_id === workspace.id, 404);
}

/**
 * A service imported from Railway also gets what Railway says about it
 * (RailwayServicePage): `railway` (the database only), `railwayDeployments` and
 * `railwayLimits` deferred in their own groups, `railwayHistory` when a partial reload asks
 * for it, over `railwayRange` (`?range=`). Null for any other service.
 */
async function railwayProps(
    req: Request,
    workspace: Workspace,
    service: ExternalService,
): Promise<Props> {
    const row = await service.related<RailwayService | null>("railway");
    if (row === null) {
        return {
            railway: null,
            railwayDeployments: null,
            railwayLimits: null,
            railwayHistory: null,
            railwayRange: null,
        };
    }
    const range = RailwayServicePage.range(req.string("range"));

    return {
        railway: Inertia.defer(() => RailwayServicePage.overview(workspace, row)),
        railwayDeployments: Inertia.defer(
            () => RailwayServicePage.deployments(row),
            "railway-deployments",
        ),
        railwayLimits: Inertia.defer(
            () => RailwayServicePage.limits(row),
            "railway-limits",
        ),
        railwayHistory: Inertia.optional(() =>
            RailwayServicePage.history(row, range),
        ),
        railwayRange: range,
    };
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>("workspace");
    const service = req.routeParameter<ExternalService>("externalService");
    own(workspace, service);

    return inertia("workspace/ExternalServiceShow", {
        workspace: await workspace.toPageProps(),
        service: await ExternalServices.detail(service),
        // For the edit dialog. The host and port are in `service`, like the address; people
        // who can't change the service don't get the username or access key.
        login: (await Gate.allows("manageMachines", workspace))
            ? ExternalServices.login(service)
            : null,
        kinds: ExternalService.kindsFor(service),
        // What the Link dialog offers: each machine and the services on it.
        machines: Inertia.defer(async () =>
            Promise.all(
                (await workspace.countedMachines().orderBy("name").get()).map(
                    async (machine) => ({
                        id: machine.id,
                        name: machine.name,
                        services: await ExternalServices.linkable(machine),
                    }),
                ),
            ),
        ),
        ...(await railwayProps(req, workspace, service)),
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>("workspace");
    await Gate.authorize("manageMachines", workspace);

    const validated = await req.validate(
        {
            ...ExternalServices.rules(workspace),
            ...ExternalServices.loginRules(),
        },
        ExternalServices.messages(),
    );
    const service = new ExternalService({
        ...ExternalServices.attributes(validated),
        ...ExternalServices.logins(validated),
    });
    service.workspace_id = workspace.id;
    service.created_by = req.user<User>()?.id ?? null;
    await service.save();
    await Activity.record(
        workspace,
        "external_service.add",
        service.name,
        null,
        null,
        { kind: service.kind },
    );

    Inertia.flash("toast", {
        type: "success",
        message: `Added ${service.name}.`,
    });

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>("workspace");
    const service = req.routeParameter<ExternalService>("externalService");
    own(workspace, service);
    await Gate.authorize("manageMachines", workspace);

    const before = service.name;
    const validated = await req.validate(
        {
            ...ExternalServices.rules(workspace, service),
            ...ExternalServices.loginRules(),
        },
        ExternalServices.messages(),
    );
    await service
        .fill({
            ...ExternalServices.attributes(validated),
            ...ExternalServices.logins(validated, service),
        })
        .save();

    if (service.wasChanged()) {
        await Activity.record(
            workspace,
            "external_service.update",
            service.name,
            null,
            null,
            before !== service.name ? { from: before } : {},
        );
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>("workspace");
    const service = req.routeParameter<ExternalService>("externalService");
    own(workspace, service);
    await Gate.authorize("manageMachines", workspace);

    await Activity.record(workspace, "external_service.remove", service.name);
    await ExternalServices.remove(service);

    Inertia.flash("toast", {
        type: "success",
        message: `Deleted ${service.name}.`,
    });

    return toRoute("workspace.services.index", { workspace: workspace.slug });
};

export const updateIcon: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>("workspace");
    const service = req.routeParameter<ExternalService>("externalService");
    own(workspace, service);
    await Gate.authorize("manageMachines", workspace);
    await req.validate({
        icon: [
            "required",
            "image",
            "mimes:png,jpg,jpeg,webp,gif",
            "max:2048",
            "dimensions:max_width=4000,max_height=4000",
        ],
    });

    const previous = service.icon_path;
    const file = req.file("icon")!;
    // UploadedFile::store(dir, 'public'): Str::random(40) plus the extension guessed from the content.
    const extension = (await inspectFile(file)).extension;
    const path = await Storage.disk("public").putFileAs(
        `external-service-icons/${workspace.id}`,
        file,
        Str.random(40) + (extension ? `.${extension}` : ""),
    );
    await service.forceFill({ icon_path: path }).save();
    if (previous !== null) await Storage.disk("public").delete(previous);

    return back();
};

export const destroyIcon: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>("workspace");
    const service = req.routeParameter<ExternalService>("externalService");
    own(workspace, service);
    await Gate.authorize("manageMachines", workspace);

    if (service.icon_path !== null) {
        await Storage.disk("public").delete(service.icon_path);
        await service.forceFill({ icon_path: null }).save();
    }

    return back();
};
