/**
 * App\Http\Controllers\Api\DaemonEnrolController (app/Http/Controllers/Api/DaemonEnrolController.php):
 * a daemon joins with its one-time token and a CSR, and gets its client certificate back
 * (port/FACTS.md §3, POST api/daemon/enrol).
 */
import { createHash } from 'node:crypto';
import { transaction } from '@/server/db';
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Machine } from '@/server/models/Machine';
import type { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { DaemonCertificateAuthority } from '@/server/support/DaemonCertificateAuthority';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { MachineMetadata } from '@/server/support/Machines/MachineMetadata';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { TeamPush } from '@/server/support/TeamPush';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { json } from '../../responses';
import type { Handler } from '../../types';

type Bag = Record<string, unknown>;

export const __invoke: Handler = async (req) => {
    const data = await req.validate({
        token: ['required', 'string', 'size:64'],
        csr: ['required', 'string', 'max:8192'],
        daemon_version: ['required', 'string', 'max:80'],
        protocol_majors: ['required', 'array'],
        'protocol_majors.*': ['integer'],
        facts: ['required', 'array'],
        'facts.hostname': ['required', 'string', 'max:255'],
        'facts.os': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.os_version': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.kernel': ['sometimes', 'nullable', 'string', 'max:200'],
        'facts.arch': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.libc': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.cpu_model': ['sometimes', 'nullable', 'string', 'max:200'],
        'facts.cpu_cores': ['sometimes', 'integer', 'min:0'],
        'facts.memory_bytes': ['sometimes', 'integer', 'min:0'],
        'facts.timezone': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.boot_ts': ['sometimes', 'integer'],
        'facts.init_system': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.docker_version': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.disks': ['sometimes', 'array', 'max:128'],
        'facts.disks.*.mount': ['required', 'string', 'max:255'],
        'facts.disks.*.device': ['required', 'string', 'max:255'],
        'facts.disks.*.fs_type': ['required', 'string', 'max:100'],
        'facts.disks.*.total_bytes': ['required', 'integer', 'min:0'],
        'facts.interfaces': ['sometimes', 'array', 'max:128'],
        'facts.interfaces.*.name': ['required', 'string', 'max:100'],
        'facts.interfaces.*.addresses': ['required', 'array', 'max:32'],
        'facts.interfaces.*.addresses.*': ['string', 'max:100'],
        'facts.interfaces.*.mac': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.hosting': ['sometimes', 'array'],
        'facts.hosting.provider': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.hosting.region': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.hosting.zone': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.hosting.instance_type': ['sometimes', 'nullable', 'string', 'max:100'],
        'facts.hosting.source': ['sometimes', 'nullable', 'string', 'max:100'],
    });

    const majors = Array.isArray(data.protocol_majors) ? data.protocol_majors : Object.values(data.protocol_majors as Bag);
    if (!majors.some((major) => major === 1)) {
        return json({ error: 'This daemon protocol is unsupported. Update the daemon.', code: 'protocol_unsupported' }, 422);
    }
    const ca = app.make<DaemonCertificateAuthority>('App\\Support\\DaemonCertificateAuthority', () => new DaemonCertificateAuthority());
    const facts = data.facts as Bag;

    return transaction(async () => {
        const enrolment = await DaemonEnrolment.query()
            .where('token_hash', createHash('sha256').update(String(data.token)).digest('hex'))
            .lockForUpdate()
            .first();
        if (enrolment === null) {
            return json({ error: 'Token not recognised.', code: 'token_invalid' }, 404);
        }
        if (enrolment.used_at != null) {
            return json({ error: 'Token already used.', code: 'token_used' }, 409);
        }
        if (enrolment.expires_at.isPast()) {
            return json({ error: 'Token expired.', code: 'token_expired' }, 410);
        }

        const workspace = await Workspace.query().lockForUpdate().findOrFail(enrolment.workspace_id);
        if (enrolment.hosted_by == null && !(await workspace.canAddMachine())) {
            return json({ error: 'The workspace machine limit was reached.', code: 'machine_limit' }, 403);
        }

        let issued: { certificate: string; serial: string };
        try {
            issued = ca.sign(String(data.csr));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            report(e);
            return json({ error: 'The certificate request could not be accepted.', code: 'certificate_unavailable' }, 503);
        }

        const uid = Str.uuid();
        let name = String(facts.hostname);
        // A package's machine can join as the record it had before (a
        // fresh server in its place), keeping its name and history.
        let machine =
            enrolment.hosted_by != null && enrolment.machine_id != null
                ? await workspace.machines().where('hosted_by', enrolment.hosted_by).lockForUpdate().find(enrolment.machine_id)
                : null;
        if (machine !== null) {
            name = machine.name;
            machine.forceFill({
                ip_address: DaemonFacts.address(facts, req.ip()) ?? '0.0.0.0',
                inventory: null,
                inventory_scanned_at: null,
                disconnected_at: null,
                last_seen_at: null,
            });
        } else {
            machine = new Machine({
                name,
                ip_address: DaemonFacts.address(facts, req.ip()) ?? '0.0.0.0',
                provider: DaemonFacts.provider(facts) ?? 'Other',
                environment: MachineEnvironment.Production,
                services_count: 0,
            });
            machine.workspace().associate(workspace);
            machine.hosted_by = enrolment.hosted_by;
            await machine.save();
        }
        const policyId = enrolment.machine_policy_id;
        machine.forceFill({
            uid,
            certificate_serial: issued.serial,
            daemon_version: data.daemon_version,
            facts,
            machine_policy_id: policyId != null && (await workspace.machinePolicies().whereKey(policyId).exists()) ? policyId : null,
        });
        machine.forceFill({ region: MachineMetadata.detectedRegion(machine, facts) });
        const metadata = (enrolment.metadata ?? {}) as Bag;
        MachineMetadata.apply(machine, Object.fromEntries(Object.entries(metadata).filter(([key]) => MachineMetadata.BUILT_IN.includes(key))) as never);
        await machine.save();
        // One tag per scope, even if a tag was renamed or merged into a scope since the command was made.
        const wanted = Array.isArray(metadata.tags) ? (metadata.tags as number[]) : [];
        const seen = new Set<string>();
        const tags = (wanted.length === 0 ? [] : await workspace.tags().whereIn('id', wanted).get())
            .filter((tag: Tag) => {
                const scope = tag.scope();
                const key = scope === null ? `id:${tag.id}` : `scope:${scope.toLowerCase()}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            })
            .map((tag: Tag) => tag.id);
        if (tags.length > 0) {
            await machine.tags().syncWithoutDetaching(tags);
            machine.unsetRelation('tags');
        }
        await machine.forceFill({ log_ip_masking: (await MachinePolicies.for(machine)).log_ip_masking }).save();
        await enrolment.update({ used_at: now(), machine_id: machine.id });
        await app.make<CloudServers>('App\\Support\\Integrations\\Servers\\CloudServers', () => new CloudServers()).claim(enrolment, machine);
        // A package's machine says what it's doing in its own words.
        if (enrolment.hosted_by == null) {
            const user = await enrolment.related<User | null>('user');
            if (user !== null || enrolment.impersonation_session_id != null) {
                await Activity.record(workspace, 'machine.connect', name, machine, user, {}, enrolment.impersonation_session_id);
            } else {
                await Activity.system(workspace, 'machine.connect', name, machine);
            }
            await TeamPush.send('Machine connected', `A machine connected on ${machine.provider}`, TeamPush.admin('admin.machines'), 'computer');
        }

        return json(
            {
                machine_id: uid,
                certificate: issued.certificate,
                ca: ca.certificate(),
                panel_host: config('daemon.gateway_host'),
                label: name,
                settings: await MachinePolicies.enrolSettings(machine),
            },
            201,
            { 'Cache-Control': 'no-store' },
        );
    });
};
