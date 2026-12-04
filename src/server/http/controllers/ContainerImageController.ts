/**
 * App\Http\Controllers\ContainerImageController (app/Http/Controllers/ContainerImageController.php):
 * newer images for containers, and the vulnerabilities in the images they run.
 *
 *   update           POST {workspace}/container-images/update                    #[Audited]
 *   check            POST {workspace}/container-images/check                     #[NotAudited]
 *   vulnerabilities  GET  {workspace}/container-images/{image}/vulnerabilities
 */
import { Gate } from '@/server/auth/gate';
import { report } from '@/server/log';
import { ContainerImage } from '@/server/models/ContainerImage';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { ImageScanner } from '@/server/support/Images/ImageScanner';
import { ImageUpdates } from '@/server/support/Images/ImageUpdates';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    update: Audited,
    check: NotAudited('A read-only check against registries'),
};

const isRuntime = (e: unknown): e is Error => e instanceof Error && e.name === 'RuntimeException';

/** Updates one container, or every container named, onto its newer image. */
export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({
        ids: ['required', 'array', 'min:1', 'max:200'],
        'ids.*': ['integer'],
    });
    const images = await ContainerImage.query()
        .whereKey((data.ids as unknown[]).map(Number))
        .whereIn('machine_id', Machine.query().where('workspace_id', workspace.id).select('id'))
        .with('machine.workspace')
        .get();
    abortIf(images.length === 0, 404);

    const updates = ImageUpdates.make();
    const queued: Record<number, string> = {};
    const failed: { id: number; container: string; error: string }[] = [];
    for (const image of images) {
        if ((await ImageUpdates.updating(image)) !== null) continue;
        try {
            queued[image.id] = String((await updates.update(image, user)).id);
        } catch (e) {
            if (!isRuntime(e)) throw e;
            failed.push({ id: image.id, container: image.container, error: e.message });
        }
    }
    const none = Object.keys(queued).length === 0;
    if (none) AuditContext.nothingChanged();
    if (none && failed.length > 0) return json({ error: failed[0].error, failed }, 409);

    return json({ queued: none ? [] : queued, failed }, 202);
};

/** Checks the workspace's containers against their registries now. */
export const check: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageMachines', workspace);
    const machines = (await ImageUpdates.due()).filter((m) => m.workspace_id === workspace.id).slice(0, 50);
    const updates = ImageUpdates.make();
    for (const machine of machines) {
        try {
            await updates.check(machine);
        } catch (e) {
            report(e);
        }
    }

    return json({ checked: machines.length });
};

export const vulnerabilities: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const image = req.routeParameter<ContainerImage>('image');
    const machine = (await image.related<Machine>('machine'))!;
    abortUnless(machine.workspace_id === workspace.id, 404);

    return json({
        container: image.container,
        image: image.image,
        scannedAt: image.scanned_at?.toIso8601String() ?? null,
        findings: image.image_id === null ? [] : await ImageScanner.findings(machine, image.image_id),
    });
};
