/**
 * App\Http\Controllers\ExternalServiceLinkController: which services on a machine use an
 * external service. Links are set by hand, from the external service's page (one at a time)
 * or from a machine readme's wiring (every external service one service uses). New in the port.
 *
 *   store    POST   {workspace}/external-services/{externalService}/links         #[Audited]
 *   destroy  DELETE {workspace}/external-services/{externalService}/links/{link}  #[Audited]
 *   update   PUT    {workspace}/machines/{machine}/external-links                 #[Audited]
 */
import { Gate } from "@/server/auth/gate";
import { Rule, ValidationException } from "@/server/laravel/validation";
import { Activity } from "@/server/models/Activity";
import { ExternalService } from "@/server/models/ExternalService";
import { ExternalServiceLink } from "@/server/models/ExternalServiceLink";
import { Machine } from "@/server/models/Machine";
import type { Workspace } from "@/server/models/Workspace";
import {
    Audited,
    type ControllerAudit,
} from "@/server/support/Audit/AuditCoverage";
import { AuditContext } from "@/server/support/Audit/AuditContext";
import { ExternalServices } from "@/server/support/ExternalServices/ExternalServices";
import { back } from "../redirect";
import { abortUnless } from "../responses";
import type { Handler } from "../types";

export const audit: ControllerAudit = {
    store: Audited,
    destroy: Audited,
    update: Audited,
};

async function serviceName(
    machine: Machine,
    identity: string,
): Promise<string> {
    return (
        (await ExternalServices.linkable(machine)).find(
            (s) => s.id === identity,
        )?.name ?? ExternalServices.nameOf(identity)
    );
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>("workspace");
    const external = req.routeParameter<ExternalService>("externalService");
    abortUnless(external.workspace_id === workspace.id, 404);
    await Gate.authorize("manageMachines", workspace);

    const data = await req.validate({
        machine_id: [
            "required",
            "integer",
            Rule.exists("machines", "id").where("workspace_id", workspace.id),
        ],
        service: ["required", "string", "max:255"],
    });
    const machine = await Machine.query()
        .whereKey(data.machine_id)
        .firstOrFail();
    const identity = String(data.service);
    const found = (await ExternalServices.linkable(machine)).find(
        (s) => s.id === identity,
    );
    if (found === undefined)
        throw ValidationException.withMessages({
            service: `Pick a service that runs on ${machine.name}.`,
        });

    const exists = await ExternalServiceLink.query()
        .where("external_service_id", external.id)
        .where("machine_id", machine.id)
        .where("service", identity)
        .exists();
    if (exists) {
        AuditContext.nothingChanged();

        return back();
    }
    await ExternalServiceLink.query().create({
        external_service_id: external.id,
        machine_id: machine.id,
        service: identity,
    });
    await Activity.record(
        workspace,
        "external_service.link",
        external.name,
        machine,
        null,
        { service: found.name },
    );

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>("workspace");
    const external = req.routeParameter<ExternalService>("externalService");
    const link = req.routeParameter<ExternalServiceLink>("link");
    abortUnless(
        external.workspace_id === workspace.id &&
            link.external_service_id === external.id,
        404,
    );
    await Gate.authorize("manageMachines", workspace);

    const machine = await link.related<Machine>("machine");
    const name = await serviceName(machine, link.service);
    await link.delete();
    await Activity.record(
        workspace,
        "external_service.unlink",
        external.name,
        machine,
        null,
        { service: name },
    );

    return back();
};

/** Sets every external service one service on the machine uses: the readme's Link dialog. */
export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>("workspace");
    const machine = req.routeParameter<Machine>("machine");
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize("manageMachines", workspace);

    const data = await req.validate({
        service: ["required", "string", "max:255"],
        external_services: ["present", "array", "max:100"],
        "external_services.*": [
            "integer",
            Rule.exists("external_services", "id").where(
                "workspace_id",
                workspace.id,
            ),
        ],
    });
    const identity = String(data.service);
    const current = await ExternalServiceLink.query()
        .where("machine_id", machine.id)
        .where("service", identity)
        .get();
    const wanted = [
        ...new Set(
            (
                Object.values(
                    data.external_services as Record<string, unknown>,
                ) as unknown[]
            ).map(Number),
        ),
    ];

    // A service that went can still lose its links, but only one that runs can gain them.
    const found = (await ExternalServices.linkable(machine)).find(
        (s) => s.id === identity,
    );
    const adding = wanted.filter(
        (id) => !current.some((link) => link.external_service_id === id),
    );
    if (found === undefined && adding.length > 0)
        throw ValidationException.withMessages({
            service: `Pick a service that runs on ${machine.name}.`,
        });
    const removing = current.filter(
        (link) => !wanted.includes(link.external_service_id),
    );
    if (adding.length === 0 && removing.length === 0) {
        AuditContext.nothingChanged();

        return back();
    }

    const name = found?.name ?? ExternalServices.nameOf(identity);
    const names = new Map(
        (
            await ExternalService.query()
                .whereIn("id", [
                    ...adding,
                    ...removing.map((link) => link.external_service_id),
                ])
                .get()
        ).map((s) => [s.id, s.name]),
    );
    for (const link of removing) {
        await link.delete();
        await Activity.record(
            workspace,
            "external_service.unlink",
            names.get(link.external_service_id) ?? null,
            machine,
            null,
            { service: name },
        );
    }
    for (const id of adding) {
        await ExternalServiceLink.query().create({
            external_service_id: id,
            machine_id: machine.id,
            service: identity,
        });
        await Activity.record(
            workspace,
            "external_service.link",
            names.get(id) ?? null,
            machine,
            null,
            { service: name },
        );
    }

    return back();
};
