/**
 * App\Http\Controllers\ImportController (app/Http/Controllers/ImportController.php): moving
 * another platform's projects into ServerOS, starting with reading them: a Dokploy or
 * Coolify install through its API, or a project Dokploy exported, then moving its ready services
 * onto a machine next to it. Reading takes a workspace admin, since it brings in every app's secrets.
 */
import { Gate } from '@/server/auth/gate';
import { MoveImport } from '@/server/jobs/MoveImport';
import { __ } from '@/server/laravel/translator';
import { Rule } from '@/server/laravel/validation';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import { Import } from '@/server/models/Import';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { CoolifyApi } from '@/server/support/Imports/Coolify/CoolifyApi';
import { DokployApi } from '@/server/support/Imports/Dokploy/DokployApi';
import { DokployBundle } from '@/server/support/Imports/Dokploy/DokployBundle';
import { DokployData } from '@/server/support/Imports/Dokploy/DokployData';
import { DokployMove } from '@/server/support/Imports/Dokploy/DokployMove';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Imports, type ImportCredentials } from '@/server/support/Imports/Imports';
import { Platform } from '@/server/support/Imports/Platform';
import { inertia } from '../inertia';
import { back, toRoute } from '../redirect';
import type { Request, UploadedFile } from '../Request';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    read: Audited,
    move: Audited,
    copyData: Audited,
    destroy: Audited,
};

const passphraseMessages = (): Record<string, string> => ({ 'passphrase.min': __('Dokploy’s export passphrases are at least 12 characters.') });

function scope(req: Request): { workspace: Workspace; record: Import } {
    const workspace = req.routeParameter<Workspace>('workspace');
    const record = req.routeParameter<Import>('import');
    abortUnless(record.workspace_id === workspace.id, 404);

    return { workspace, record };
}

async function contentsOf(file: UploadedFile): Promise<string> {
    return Buffer.from(await file.arrayBuffer()).toString('utf8');
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageSettings', workspace);
    const asked = req.input('platform');
    const platform = typeof asked === 'string' && Platform.ALL.includes(asked) ? asked : Platform.DOKPLOY;
    const data = await req.validate(
        {
            platform: ['nullable', 'string', Rule.in([...Platform.ALL])],
            source: ['required', Rule.in(Platform.sources(platform))],
            url: ['required_if:source,api', 'nullable', 'string', 'max:500'],
            api_key: ['required_if:source,api', 'nullable', 'string', 'max:500'],
            file: ['required_if:source,file', 'nullable', 'file', `max:${DokployBundle.MAX_UPLOAD_KB}`],
            passphrase: ['required_if:source,file', 'nullable', 'string', 'min:12', 'max:500'],
            machine: ['nullable', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        },
        passphraseMessages(),
    );

    let credentials: ImportCredentials;
    let label: string;
    if (data.source === 'api') {
        const coolify = platform === Platform.COOLIFY;
        const url = (coolify ? CoolifyApi : DokployApi).normalise(String(data.url ?? ''));
        if (url === null) {
            throw ValidationException.withMessages({
                url: coolify
                    ? __('Enter the address you open Coolify at, like https://coolify.example.com.')
                    : __('Enter the address you open Dokploy at, like https://dokploy.example.com.'),
            });
        }
        // It's kept as the import's label, to read it again from.
        if ([...url].length > 255) {
            throw ValidationException.withMessages({
                url: coolify
                    ? __('That address is too long. Use the one Coolify opens at, like https://coolify.example.com.')
                    : __('That address is too long. Use the one Dokploy opens at, like https://dokploy.example.com.'),
            });
        }
        credentials = { url, key: String(data.api_key ?? '').trim() };
        label = url;
    } else {
        const file = data.file as UploadedFile;
        const contents = await contentsOf(file);
        if (!DokployBundle.looksLikeOne(contents)) {
            throw ValidationException.withMessages({ file: __('That isn’t a Dokploy export. In Dokploy, open the project and choose Export to get a .dokploy file.') });
        }
        credentials = { bundle: contents, passphrase: String(data.passphrase ?? '') };
        label = file.name;
    }

    // One read at a time: each can be large.
    if (await Imports.reading(workspace)) {
        throw ValidationException.withMessages({ source: __('An import is still being read. Wait for it to finish, then start another.') });
    }
    const machine = data.machine !== null && data.machine !== undefined ? ((await workspace.machines().whereKey(data.machine).first()) as Machine | null) : null;
    const record = await Imports.start(workspace, req.user<User>(), machine, String(data.source), label, credentials, platform);
    await Activity.record(workspace, 'import.create', record.label, null, null, { platform, source: record.source });

    return toRoute('workspace.imports.show', [workspace, record]);
};

export const show: Handler = async (req) => {
    const { workspace, record } = scope(req);
    await Gate.forUser(req.user<User>()).authorize('manageSettings', workspace);
    const machines = (await workspace.machines().orderBy('name').select('id', 'name').get()) as Machine[];

    return inertia('workspace/ImportShow', {
        workspace: await workspace.toPageProps(),
        summary: await Imports.present(record),
        preview: () => Imports.preview(record),
        moves: () => Imports.moves(record),
        canCopyData: DokployData.enabled(),
        machines: machines.map((machine) => ({ id: machine.id, name: machine.name })),
    });
};

export const update: Handler = async (req) => {
    const { workspace, record } = scope(req);
    await Gate.forUser(req.user<User>()).authorize('manageSettings', workspace);
    const data = await req.validate({
        machine: ['nullable', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
    });
    if (record.status === Import.READING) {
        throw ValidationException.withMessages({ machine: __('Wait until it’s read, then change it.') });
    }
    // What's moved is on that machine: the rest has to go there too.
    const chosen = data.machine === null || data.machine === undefined ? null : Math.trunc(Number(data.machine));
    if ((await record.items().whereNotNull('service').exists()) && chosen !== record.machine_id) {
        throw ValidationException.withMessages({ machine: __('Services have moved to this machine already, so the rest move there too.') });
    }

    await record.forceFill({ machine_id: data.machine ?? null }).save();
    await record.load('machine');
    await Activity.record(workspace, 'import.update', record.label, null, null, { machine: record.getRelation<Machine | null>('machine')?.name ?? null });

    return back();
};

/**
 * Reads it again, from the same install or a new export of the same project: what's read isn't
 * kept with what it was read with, so the key, or the file and its passphrase, come again.
 */
export const read: Handler = async (req) => {
    const { workspace, record } = scope(req);
    await Gate.forUser(req.user<User>()).authorize('manageSettings', workspace);
    const data = await req.validate(
        record.source === 'api'
            ? { api_key: ['required', 'string', 'max:500'] }
            : { file: ['required', 'file', `max:${DokployBundle.MAX_UPLOAD_KB}`], passphrase: ['required', 'string', 'min:12', 'max:500'] },
        passphraseMessages(),
    );
    if (record.status === Import.READING || (await Imports.reading(workspace))) {
        throw ValidationException.withMessages({ import: __('An import is still being read. Wait for it to finish, then start another.') });
    }

    let credentials: ImportCredentials;
    if (record.source === 'api') {
        const url = (record.platform === Platform.COOLIFY ? CoolifyApi : DokployApi).normalise(record.label);
        if (url === null) {
            throw ValidationException.withMessages({ import: __('ServerOS can’t read that address again. Import it again from the Projects page.') });
        }
        credentials = { url, key: String(data.api_key ?? '').trim() };
    } else {
        const contents = await contentsOf(data.file as UploadedFile);
        if (!DokployBundle.looksLikeOne(contents)) {
            throw ValidationException.withMessages({ file: __('That isn’t a Dokploy export. In Dokploy, open the project and choose Export to get a .dokploy file.') });
        }
        credentials = { bundle: contents, passphrase: String(data.passphrase ?? '') };
    }
    await Imports.readAgain(record, credentials);
    await Activity.record(workspace, 'import.read', record.label, null, null, { source: record.source, platform: record.platform });

    return back();
};

export const move: Handler = async (req) => {
    const { workspace, record } = scope(req);
    const gate = Gate.forUser(req.user<User>());
    await gate.authorize('manageSettings', workspace);
    // It deploys onto a machine, which takes what deploying does.
    await gate.authorize('manageMachines', workspace);
    if (record.status !== Import.READY) {
        throw ValidationException.withMessages({ import: __('Wait until it’s read, then move it.') });
    }
    if (Imports.cleared(record)) {
        throw ValidationException.withMessages({ import: Imports.clearedMessage() });
    }
    const machine = await record.related<Machine | null>('machine');
    if (machine === null) {
        throw ValidationException.withMessages({ machine: __('Choose the machine to move it to first.') });
    }
    try {
        DokployMove.assertOwnMachine(record, machine);
    } catch (e) {
        if (e instanceof RuntimeException) throw ValidationException.withMessages({ machine: e.message });
        throw e;
    }

    // On the page it's the person's own Compose file going onto their own machine.
    if (!(await MoveImport.start(record, req.user<User>() as User, true))) {
        throw ValidationException.withMessages({ import: __('It’s already moving. Move it again once that’s done.') });
    }
    await Activity.record(workspace, 'import.move', record.label, machine);

    return back();
};

export const copyData: Handler = async (req) => {
    abortUnless(DokployData.enabled(), 404);
    const { workspace, record } = scope(req);
    const gate = Gate.forUser(req.user<User>());
    await gate.authorize('manageSettings', workspace);
    // It runs in containers on the machine, which takes what managing machines does.
    await gate.authorize('manageMachines', workspace);
    if (!(await record.items().where('state', 'done').whereNotNull('service').exists())) {
        throw ValidationException.withMessages({ import: __('Move the services first, then copy their data.') });
    }

    let started: number;
    try {
        started = await DokployData.make().start(record, req.user<User>() as User);
    } catch (e) {
        if (e instanceof RuntimeException) throw ValidationException.withMessages({ import: e.message });
        throw e;
    }
    if (started === 0) {
        // Each database's row says why: skipped, already copying, or what's missing.
        throw ValidationException.withMessages({ import: __('No copy started. Each database’s row says why.') });
    }
    await Activity.record(workspace, 'import.copy', record.label, await record.related<Machine | null>('machine'), null, { databases: started });

    return back();
};

export const destroy: Handler = async (req) => {
    const { workspace, record } = scope(req);
    await Gate.forUser(req.user<User>()).authorize('manageSettings', workspace);
    // Its items are what lets go of the old container a copy adopted: deleted, it would stay ServerOS's.
    // Without its machine, there's nothing left to let go of.
    const holding = await record
        .items()
        .where((q) => {
            q.whereIn('data_state', DokployData.BUSY);
            if (record.machine_id !== null) q.orWhereNotNull('data_adopted');
        })
        .exists();
    if (holding) {
        throw ValidationException.withMessages({
            import: __('Wait until its data has copied and ServerOS has let go of :platform’s database containers, then discard it.', { platform: Platform.name(record.platform) }),
        });
    }

    await record.delete();
    await Activity.record(workspace, 'import.delete', record.label);

    return toRoute('workspace.projects.index', workspace);
};

