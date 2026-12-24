/**
 * App\Http\Controllers\MachineMoveController (app/Http/Controllers/MachineMoveController.php):
 * a machine's portable file, the check before moving it, and its moves to another machine
 * (support/Machines/MachineMoves).
 *
 *   file        GET   {workspace}/machines/{machine}/machine-file           workspace.machines.machine-file    #[Audited]
 *   check       POST  {workspace}/machines/{machine}/move-check             workspace.machines.move-check      #[Audited]
 *   store       POST  {workspace}/machines/{machine}/moves                  workspace.machines.moves.store     #[Audited]
 *   show        GET   {workspace}/machines/{machine}/moves/{move}           workspace.machines.moves.show
 *   switchOver  POST  {workspace}/machines/{machine}/moves/{move}/switch    workspace.machines.moves.switch    #[Audited]
 *   rollBack    POST  {workspace}/machines/{machine}/moves/{move}/rollback  workspace.machines.moves.rollback  #[Audited]
 *   finish      POST  {workspace}/machines/{machine}/moves/{move}/finish    workspace.machines.moves.finish    #[Audited]
 *   cancel      POST  {workspace}/machines/{machine}/moves/{move}/cancel    workspace.machines.moves.cancel    #[Audited]
 *   retry       POST  {workspace}/machines/{machine}/moves/{move}/retry     workspace.machines.moves.retry     #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { Rule } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { Machine } from '@/server/models/Machine';
import { MachineMove } from '@/server/models/MachineMove';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { CloudflareTunnel } from '@/server/support/Machines/CloudflareTunnel';
import { MachineFile } from '@/server/support/Machines/MachineFile';
import { MachineMoveCheck } from '@/server/support/Machines/MachineMoveCheck';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { Request } from '../Request';
import { abortUnless, HttpResponse, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    file: Audited,
    check: Audited,
    store: Audited,
    switchOver: Audited,
    rollBack: Audited,
    finish: Audited,
    cancel: Audited,
    retry: Audited,
};

export const file: Handler = async (req) => {
    const { workspace, machine } = await managed(req);

    const contents = await MachineFile.for(machine);
    await Activity.record(workspace, 'machine.file', machine.name, machine);
    const name = `${Str.slug(machine.name) || 'machine'}.serveros.json`;

    return new HttpResponse(JSON.stringify(contents, null, 4), 200, {
        'content-type': 'application/json',
        'content-disposition': `attachment; filename="${name}"`,
        'cache-control': 'no-store, private',
    });
};

export const check: Handler = async (req) => {
    const { workspace, machine } = await managed(req);
    // A read-only check: nothing is sent to either machine.
    AuditContext.nothingChanged();

    return json(await new MachineMoveCheck().run(machine, await target(req, workspace, machine)));
};

export const store: Handler = async (req) => {
    const user = req.user<User>() as User;
    abortUnless(MachineMoves.enabled(user), 404);
    const { workspace, machine } = await managed(req);
    const to = await target(req, workspace, machine);
    // The whole machine, or only the apps ServerOS deployed: without one, whichever the check offers.
    const { mode } = await req.validate({ mode: ['nullable', 'string', Rule.in(['apps', 'machine'])] });

    try {
        const move = await MachineMoves.make().start(machine, to, user, typeof mode === 'string' ? mode : null);

        return json(await MachineMoves.present(move), 202);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;

        return json({ error: e.message }, 409);
    }
};

export const show: Handler = async (req) => json(await MachineMoves.present(await moveOf(req)));

export const switchOver: Handler = async (req) => {
    const move = await moveOf(req);
    // The source's Cloudflare Tunnel token, when it has one to move.
    const { tunnel_token: token } = await req.validate({ tunnel_token: ['nullable', 'string', 'max:4096'] });

    return act(move, (moves) => moves.switchOver(move, req.user<User>() as User, typeof token === 'string' ? CloudflareTunnel.tokenFrom(token) : null));
};

export const rollBack: Handler = async (req) => {
    const move = await moveOf(req);

    return act(move, (moves) => moves.rollBack(move, req.user<User>() as User));
};

export const finish: Handler = async (req) => {
    const move = await moveOf(req);

    return act(move, (moves) => moves.finish(move, req.user<User>() as User));
};

export const cancel: Handler = async (req) => {
    const move = await moveOf(req);

    return act(move, (moves) => moves.cancel(move, req.user<User>() as User));
};

export const retry: Handler = async (req) => {
    const move = await moveOf(req);

    return act(move, (moves) => moves.retry(move, req.user<User>() as User));
};

async function act(move: MachineMove, action: (moves: MachineMoves) => Promise<void>) {
    try {
        await action(MachineMoves.make());
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;

        return json({ error: e.message }, 409);
    }

    return json(await MachineMoves.present(await move.refresh()));
}

async function managed(req: Request): Promise<{ workspace: Workspace; machine: Machine }> {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    return { workspace, machine };
}

async function moveOf(req: Request): Promise<MachineMove> {
    const { workspace, machine } = await managed(req);

    return MachineMove.query()
        .where('workspace_id', workspace.id)
        .where('from_machine_id', machine.id)
        .findOrFail(Number(req.routeParameter<string>('move')));
}

async function target(req: Request, workspace: Workspace, machine: Machine): Promise<Machine> {
    const data = await req.validate(
        { to: ['required', 'integer', Rule.notIn([machine.id]), Rule.exists('machines', 'id').where('workspace_id', workspace.id)] },
        { 'to.not_in': __('Pick a different machine to move to.'), 'to.exists': __('Pick a machine in this workspace.') },
    );

    return Machine.query().findOrFail(Number(data.to));
}
