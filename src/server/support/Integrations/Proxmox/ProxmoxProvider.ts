/**
 * App\Support\Integrations\Proxmox\ProxmoxProvider: Proxmox VE, one node or a whole cluster.
 * QEMU VMs are servers ServerOS manages; LXC containers are listed and linked, but read only.
 *
 * A server's id is its VMID, which is unique in a cluster; the node it's on is looked up for
 * each call, since VMs move between nodes. Actions are Proxmox tasks, followed by their UPID.
 * Snapshot ids are "vmid-name" (names start with a letter), since Proxmox names snapshots per VM.
 *
 * Proxmox can't take cloud-init user data through its API (snippets can't be uploaded), so a
 * new VM is cloned from a template, given its size and cloud-init user, keys and network,
 * started, and ServerOS is installed through the QEMU guest agent (RunsCommands).
 *
 *   await new ProxmoxProvider().servers(integration);
 */
import { Sleep } from '@/server/laravel/sleep';
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { filterIp } from '@/server/laravel/ip';
import { floatval, intval, strval } from '@/server/laravel/php';
import type { Integration } from '@/server/models/Integration';
import { Capability } from '../Capability';
import { isArrayValue, isNumeric, phpRound, rawurlencode, row, type Row, spaceship, strcmp, strnatcasecmp, values, versionCompare } from '../cloud';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { IntegrationFailed } from '../IntegrationFailed';
import { truthy } from '../php';
import { Provider, type ProviderContract } from '../Provider';
import { ActionState } from '../Servers/ActionState';
import { CommandRun } from '../Servers/CommandRun';
import type { LimitsServers } from '../Servers/LimitsServers';
import type { ManagesServers } from '../Servers/ManagesServers';
import type { NewServer } from '../Servers/NewServer';
import type { PreparesServers } from '../Servers/PreparesServers';
import { type RunsCommands, RunsCommandsState } from '../Servers/RunsCommands';
import { Server } from '../Servers/Server';
import { ServerImage } from '../Servers/ServerImage';
import { ServerLocation } from '../Servers/ServerLocation';
import { ServerPlans } from '../Servers/ServerPlans';
import { ServerRules } from '../Servers/ServerRules';
import { ServerSize } from '../Servers/ServerSize';
import type { ServerType } from '../Servers/ServerType';
import { SizeChange } from '../Servers/SizeChange';
import type { SizesFreely } from '../Servers/SizesFreely';
import { SizeLimits } from '../Servers/SizeLimits';
import { Snapshot } from '../Servers/Snapshot';
import { StartedServer } from '../Servers/StartedServer';
import { ProxmoxClient } from './ProxmoxClient';

const SKIP_INTERFACES = /^(?:lo|docker\d*|br-|veth|virbr|cni|flannel|cali|kube|tun|tap|wg|tailscale|zt)/;

/** What ServerOS asks a token for, and the guest agent's own privilege before Proxmox VE 9. */
const PRIVILEGES = ['VM.Audit', 'VM.PowerMgmt', 'VM.Config.CPU', 'VM.Config.Memory', 'VM.Config.Disk', 'VM.Config.Cloudinit', 'VM.Snapshot', 'VM.Clone', 'VM.Allocate', 'Datastore.AllocateSpace'];

const GIB = 1024 ** 3;

const DISK_KEY = /^(?:scsi|virtio|sata|ide)\d+$/;

type Fact = { label: string; value: string };

export class ProxmoxProvider extends Provider implements LimitsServers, ManagesServers, PreparesServers, RunsCommands, SizesFreely {
    override readonly contracts: readonly ProviderContract[] = ['LimitsServers', 'ManagesServers', 'PreparesServers', 'RunsCommands', 'SizesFreely'];

    key(): string {
        return 'proxmox';
    }

    name(): string {
        return 'Proxmox';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'url',
                label: Provider.t('Address'),
                secret: false,
                help: Provider.t('The https address you open Proxmox VE at. Port 8006 unless you changed it. Any node of a cluster works.'),
                placeholder: 'https://pve.example.com:8006',
                rules: ['required', 'string', 'max:200'],
            }),
            new ConnectField({
                key: 'token',
                label: Provider.t('API token'),
                help: Provider.t(
                    'In Proxmox, open Datacenter › Permissions › API Tokens and add one. Give it the PVEVMAdmin role on / (or untick Privilege Separation), and paste it as user@realm!tokenid=secret.',
                ),
                placeholder: 'serveros@pve!panel=…',
                rules: ['required', 'string', 'max:300'],
            }),
            new ConnectField({
                key: 'fingerprint',
                label: Provider.t('Certificate fingerprint'),
                secret: false,
                help: Provider.t(
                    'Proxmox makes its own certificate, so pin it: open the node, then System › Certificates, and copy the SHA-256 fingerprint of pve-ssl.pem. Leave it empty if the certificate is from a trusted authority.',
                ),
                placeholder: 'AB:CD:EF:…',
                rules: ['nullable', 'string', 'max:200'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Servers, Capability.CreateServers, Capability.Resize, Capability.Power, Capability.Snapshots, Capability.DeleteServers];
    }

    capabilitiesOf(server: Server): Capability[] {
        return server.type === 'lxc' ? [Capability.Servers] : this.capabilities();
    }

    override describe(capability: Capability): string {
        switch (capability) {
            case Capability.Servers:
                return Provider.t('Lists the VMs and containers on every node, and matches them to your machines by the addresses the guest agent reports. Containers are read only.');
            case Capability.CreateServers:
                return Provider.t(
                    'Clones a VM from a template you pick, sets its size and cloud-init, starts it and installs ServerOS through the QEMU guest agent. Without the agent, you get one command to run on it.',
                );
            case Capability.Resize:
                return Provider.t('Changes a linked VM’s cores and memory, live where Proxmox can and with a restart where it can’t, and grows its disk.');
            case Capability.Power:
                return Provider.t('Restarts a linked VM, or stops and starts it, even when its daemon is offline.');
            case Capability.Snapshots:
                return Provider.t('Takes, lists and deletes snapshots of a linked VM. Roll back from Proxmox.');
            case Capability.DeleteServers:
                return Provider.t('Stops a linked VM and destroys it with its disks, and takes it out of backup jobs.');
            default:
                return super.describe(capability);
        }
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const address = ProxmoxClient.normalise(credentials.url ?? null);
        if (address === null) {
            throw new IntegrationFailed(Provider.t('That isn’t a Proxmox address. Use the https:// address you open it at, like https://pve.example.com:8006.'), IntegrationFailed.INVALID, null, 'url');
        }
        const token = ProxmoxClient.token(credentials.token ?? null);
        if (token === null) {
            throw IntegrationFailed.hint(Provider.t('That isn’t a Proxmox API token. Paste it as user@realm!tokenid=secret.'), IntegrationFailed.INVALID, null, 'token');
        }
        let fingerprint: string | null = null;
        if (strval(credentials.fingerprint ?? '').trim() !== '') {
            fingerprint = ProxmoxClient.fingerprint(credentials.fingerprint);
            if (fingerprint === null) {
                throw IntegrationFailed.hint(Provider.t('That isn’t a SHA-256 fingerprint. It’s 64 hex digits, in pairs like AB:CD:EF.'), IntegrationFailed.INVALID, null, 'fingerprint');
            }
        }

        const client = new ProxmoxClient(address, token, fingerprint);
        const version = await client.read('version');
        if (!isArrayValue(version) || typeof version.version !== 'string') {
            throw new IntegrationFailed(Provider.t('That address answered, but not the way Proxmox VE does. Check the address and port.'), IntegrationFailed.INVALID, null, 'url');
        }
        const nodes = values(await client.read('nodes')).filter(isArrayValue);

        let cluster: string | null = null;
        try {
            for (const entry of values(await client.read('cluster/status'))) {
                if (isArrayValue(entry) && entry.type === 'cluster' && typeof entry.name === 'string') cluster = entry.name;
            }
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.refusedCredentials()) throw e;
        }

        const missing = await this.missingPrivileges(client, version.version);
        if (missing.includes('VM.Audit')) {
            throw IntegrationFailed.hint(Provider.t('This token can’t see any VMs. Give it the PVEVMAdmin role on /, or untick Privilege Separation.'), IntegrationFailed.PERMISSION, null, 'token');
        }

        const guests = values(await client.read('cluster/resources', { type: 'vm' })).filter(isArrayValue);
        const count = (type: string, template: number): number => guests.filter((g) => g.type === type && intval(g.template ?? 0) === template).length;
        const firstNode = typeof nodes[0]?.node === 'string' ? nodes[0].node : null;

        return new ConnectedAccount(
            cluster ?? (nodes.length === 1 && firstNode !== null ? firstNode : ProxmoxClient.host(address)),
            {
                address: ProxmoxClient.host(address) + ':' + ProxmoxClient.port(address),
                version: version.version,
                cluster,
                nodes: nodes.length,
                vms: count('qemu', 0),
                containers: count('lxc', 0),
                templates: count('qemu', 1),
                servers: count('qemu', 0) + count('lxc', 0),
                token: ProxmoxClient.tokenId(token),
                pinned: fingerprint !== null,
                fingerprint: fingerprint === null ? null : ProxmoxClient.showFingerprint(fingerprint),
                missing: missing.length === 0 ? null : missing.join(', '),
            },
            { url: address, token, fingerprint: fingerprint ?? '' },
        );
    }

    override async summary(integration: Integration): Promise<string> {
        const nodes = intval(integration.meta?.nodes ?? 0);
        const servers = intval(integration.meta?.servers ?? 0);

        return (
            (nodes === 1 ? Provider.t('1 node') : Provider.t(':count nodes', { count: nodes })) +
            ' · ' +
            (servers === 1 ? Provider.t('1 server') : Provider.t(':count servers', { count: servers }))
        );
    }

    override async facts(integration: Integration): Promise<Fact[]> {
        const meta: Row = integration.meta ?? {};
        const types: Record<string, number> = {};
        for (const server of await integration.servers().get()) {
            const details: unknown = server.details;
            const type = isArrayValue(details) ? (details.type ?? null) : null;
            const key = type === null ? '' : strval(type);
            types[key] = (types[key] ?? 0) + 1;
        }
        const fingerprint = meta.fingerprint;

        return [
            typeof meta.address === 'string' ? { label: Provider.t('Address'), value: meta.address } : null,
            typeof meta.version === 'string' ? { label: Provider.t('Proxmox VE'), value: meta.version } : null,
            { label: Provider.t('Cluster'), value: typeof meta.cluster === 'string' ? meta.cluster : Provider.t('Single node') },
            { label: Provider.t('Nodes'), value: String(intval(meta.nodes ?? 0)) },
            { label: Provider.t('VMs'), value: String(intval(types.qemu ?? meta.vms ?? 0)) },
            { label: Provider.t('Containers'), value: String(intval(types.lxc ?? meta.containers ?? 0)) },
            typeof meta.token === 'string' ? { label: Provider.t('Token ID'), value: meta.token } : null,
            {
                label: Provider.t('Certificate'),
                value: truthy(meta.pinned) && typeof fingerprint === 'string' ? Provider.t('Pinned, ending :end', { end: fingerprint.slice(-11) }) : Provider.t('Trusted authority'),
            },
            typeof meta.missing === 'string' ? { label: Provider.t('Missing privileges'), value: meta.missing } : null,
        ].filter((fact): fact is Fact => fact !== null);
    }

    override async usage(integration: Integration): Promise<string[]> {
        const containers = (await integration.servers().get()).filter((server) => {
            const details: unknown = server.details;
            return isArrayValue(details) && details.type === 'lxc';
        }).length;
        const made = await integration.operations().where('kind', 'create').whereIn('state', ['queued', 'running']).count();
        const out: string[] = [];
        if (containers > 0) {
            out.push(
                containers === 1
                    ? Provider.t('1 container is listed read only. ServerOS doesn’t change containers.')
                    : Provider.t(':count containers are listed read only. ServerOS doesn’t change containers.', { count: containers }),
            );
        }
        if (made > 0) {
            out.push(made === 1 ? Provider.t('1 new VM is being made here.') : Provider.t(':count new VMs are being made here.', { count: made }));
        }

        return out;
    }

    async servers(integration: Integration): Promise<Server[]> {
        const client = this.client(integration);
        const servers: Server[] = [];
        for (const guest of await this.guests(client)) {
            if (intval(guest.template ?? 0) === 0 && (guest.type === 'qemu' || guest.type === 'lxc')) {
                servers.push(await this.toServer(integration, client, guest));
            }
        }

        return servers;
    }

    async server(integration: Integration, id: string): Promise<Server | null> {
        const client = this.client(integration);
        const guest = await this.guest(client, id);

        return guest === null || intval(guest.template ?? 0) === 1 ? null : this.toServer(integration, client, guest);
    }

    async plans(integration: Integration): Promise<ServerPlans> {
        return ServerPlans.fromArray(
            await Cache.remember<Row>(`integrations:${integration.id}:plans`, now().addMinutes(10), async () => {
                const client = this.client(integration);
                const locations: ServerLocation[] = [];
                for (const node of values(await client.read('nodes'))) {
                    if (isArrayValue(node) && typeof node.node === 'string' && (node.status ?? 'online') === 'online') {
                        locations.push(new ServerLocation(node.node, node.node, ''));
                    }
                }

                const images: ServerImage[] = [];
                for (const guest of await this.guests(client)) {
                    if (guest.type !== 'qemu' || intval(guest.template ?? 0) !== 1) continue;
                    const node = strval(guest.node ?? '');
                    const vmid = strval(guest.vmid ?? '');
                    const config = row(await client.read(`nodes/${node}/qemu/${vmid}/config`));
                    const disk = ProxmoxProvider.bootDisk(config);
                    images.push(
                        new ServerImage(
                            vmid,
                            strval(guest.name ?? `VM ${vmid}`),
                            strval(config.ostype ?? 'l26').startsWith('w') ? 'windows' : 'linux',
                            null,
                            (config.arch ?? 'x86_64') === 'aarch64' ? 'arm' : 'x86',
                            false,
                            node,
                            new ServerSize(
                                ProxmoxProvider.vcpus(config),
                                phpRound(ProxmoxProvider.memoryMb(config) / 1024, 2),
                                disk?.[1] ?? Math.round(floatval(guest.maxdisk ?? 0) / GIB),
                            ),
                            ProxmoxProvider.agentOn(config.agent ?? null),
                            ProxmoxProvider.hasCloudInit(config),
                        ),
                    );
                }
                images.sort((a, b) => spaceship([!(a.agent && a.cloudInit), !a.cloudInit, a.label], [!(b.agent && b.cloudInit), !b.cloudInit, b.label]));
                if (images.length > 0 && images[0].cloudInit) {
                    const first = images[0];
                    images[0] = new ServerImage(first.id, first.label, first.os, first.version, first.architecture, true, first.location, first.size, first.agent, first.cloudInit);
                }

                return new ServerPlans(locations, [], images, [], '').toArray();
            }),
        );
    }

    async create(integration: Integration, server: NewServer, _userData: string): Promise<StartedServer> {
        const client = this.client(integration);
        const template = await this.guest(client, server.image);
        if (template === null || intval(template.template ?? 0) !== 1 || template.type !== 'qemu') {
            throw new IntegrationFailed(Provider.t('That template isn’t in Proxmox any more. Pick another.'), IntegrationFailed.NOT_FOUND);
        }
        const node = strval(template.node);
        const vmid = strval(await client.read('cluster/nextid'));
        if (!/^\d+$/.test(vmid)) {
            throw new IntegrationFailed(Provider.t('Proxmox didn’t give a free VM ID. Try again in a minute.'));
        }

        const upid = await client.task('POST', `nodes/${node}/qemu/${server.image}/clone`, {
            newid: intval(vmid),
            name: server.name,
            full: 1,
            description: 'Made from ServerOS.',
        });
        const size = server.size ?? new ServerSize(ProxmoxProvider.vcpus({}), 2, Math.round(floatval(template.maxdisk ?? 0) / GIB));

        return new StartedServer(
            new Server(vmid, server.name, 'starting', 'qemu', Provider.t('VM'), size.cores, size.memoryGb, size.diskGb, node, null, null, null, null, 'x86'),
            upid,
        );
    }

    async prepare(integration: Integration, id: string, server: NewServer): Promise<string | null> {
        const [client, node] = await this.locate(integration, id);
        const path = `nodes/${node}/qemu/${id}`;
        const config = row(await client.read(`${path}/config`));

        const changes: Row = {};
        if (server.size !== null) {
            Object.assign(changes, this.cpuChange(config, server.size.cores));
            if (server.size.memoryMb() !== ProxmoxProvider.memoryMb(config)) changes.memory = server.size.memoryMb();
        }
        if (server.user !== null && server.user !== '') changes.ciuser = server.user;
        if (server.publicKeys.length > 0) changes.sshkeys = rawurlencode(server.publicKeys.join('\n'));
        changes.ipconfig0 = server.address === null ? 'ip=dhcp' : `ip=${server.address},gw=${server.gateway ?? ''}`;
        await client.put(`${path}/config`, changes);

        const disk = ProxmoxProvider.bootDisk(config);
        if (server.size !== null && disk !== null && server.size.diskGb > disk[1]) {
            await this.waitFor(client, await client.task('PUT', `${path}/resize`, { disk: disk[0], size: server.size.diskGb + 'G' }), 60);
        }

        return client.task('POST', `${path}/status/start`);
    }

    async resizeTypes(_integration: Integration, _server: Server): Promise<ServerType[]> {
        return [];
    }

    async resize(_integration: Integration, _id: string, _type: string, _growDisk: boolean): Promise<string | null> {
        throw new IntegrationFailed(Provider.t('Proxmox VMs are resized by size, not by type.'));
    }

    async sizeLimits(integration: Integration, server: Server): Promise<SizeLimits> {
        const [client, node] = await this.locate(integration, server.id);
        const config = row(await client.read(`nodes/${node}/qemu/${server.id}/config`));
        const host = values(await client.read('nodes')).find((n): n is Row => isArrayValue(n) && n.node === node) ?? null;
        const hotplug = strval(config.hotplug ?? 'network,disk,usb');
        const disk = ProxmoxProvider.bootDisk(config);

        return new SizeLimits(
            Math.max(1, intval(host?.maxcpu ?? 512)),
            host !== null && host.maxmem !== undefined && host.maxmem !== null ? Math.floor(floatval(host.maxmem) / GIB) : 4096.0,
            disk?.[1] ?? server.diskGb,
            false,
            /(?:^|,)memory(?:,|$)/.test(hotplug) && strval(config.numa ?? '0') === '1',
        );
    }

    async resizeTo(integration: Integration, id: string, size: ServerSize, restart: boolean): Promise<SizeChange> {
        const [client, node, guest] = await this.locate(integration, id);
        const path = `nodes/${node}/qemu/${id}`;
        const config = row(await client.read(`${path}/config`));

        const disk = ProxmoxProvider.bootDisk(config);
        if (disk !== null && size.diskGb > disk[1]) {
            await this.waitFor(client, await client.task('PUT', `${path}/resize`, { disk: disk[0], size: size.diskGb + 'G' }), 60);
        }

        const changes: Row = this.cpuChange(config, size.cores);
        if (size.memoryMb() !== ProxmoxProvider.memoryMb(config)) changes.memory = size.memoryMb();
        if (Object.keys(changes).length === 0) return new SizeChange();
        await client.put(`${path}/config`, changes);

        if (guest.status !== 'running') return new SizeChange();
        let pending = false;
        for (const entry of values(await client.read(`${path}/pending`))) {
            if (isArrayValue(entry) && ['cores', 'sockets', 'memory'].includes(entry.key as string) && Object.prototype.hasOwnProperty.call(entry, 'pending')) pending = true;
        }
        if (!pending) return new SizeChange();

        return restart ? new SizeChange(await client.task('POST', `${path}/status/reboot`)) : new SizeChange(null, false);
    }

    rules(): ServerRules {
        return new ServerRules({
            resizeNeedsPowerOff: false,
            resizeDisk: ServerRules.DISK_OPTIONAL,
            resizeDown: true,
            gracefulRestart: true,
            snapshotsPerServer: true,
            sizing: ServerRules.SIZING_CUSTOM,
            powerCycleSteps: true,
        });
    }

    async shutdown(integration: Integration, id: string): Promise<string | null> {
        return this.power(integration, id, 'shutdown');
    }

    async powerOff(integration: Integration, id: string): Promise<string | null> {
        return this.power(integration, id, 'stop');
    }

    async powerOn(integration: Integration, id: string): Promise<string | null> {
        return this.power(integration, id, 'start');
    }

    async reboot(integration: Integration, id: string): Promise<string | null> {
        return this.power(integration, id, 'reboot');
    }

    // rules() has powerCycleSteps, so ServerOperations stops it and starts it again; this is the short way for anything else.
    async powerCycle(integration: Integration, id: string): Promise<string | null> {
        const [client, node, guest] = await this.locate(integration, id);
        if (guest.status === 'running') {
            await this.waitFor(client, await client.task('POST', `nodes/${node}/qemu/${id}/status/stop`), 30);
        }

        return client.task('POST', `nodes/${node}/qemu/${id}/status/start`);
    }

    async action(integration: Integration, actionId: string): Promise<ActionState> {
        const node = ProxmoxClient.nodeOfTask(actionId);
        if (node === null) throw new IntegrationFailed(Provider.t('Something went wrong on ServerOS’s side. Check the server in the provider’s console.'));

        return ProxmoxProvider.taskState(row(await this.client(integration).read(`nodes/${node}/tasks/${rawurlencode(actionId)}/status`)));
    }

    async snapshots(integration: Integration, serverId: string): Promise<Snapshot[]> {
        const [client, node] = await this.locate(integration, serverId);
        const path = `nodes/${node}/qemu/${serverId}`;
        const snapshots: Snapshot[] = [];
        for (const s of values(await client.read(`${path}/snapshot`))) {
            if (!isArrayValue(s) || typeof s.name !== 'string' || s.name === 'current') continue;
            snapshots.push(
                new Snapshot(
                    serverId + '-' + s.name,
                    typeof s.description === 'string' && s.description.trim() !== '' ? s.description.trim() : s.name,
                    'available',
                    null,
                    null,
                    isNumeric(s.snaptime) ? Carbon.createFromTimestamp(intval(s.snaptime)).toAtomString() : null,
                ),
            );
        }
        snapshots.sort((a, b) => strcmp(b.createdAt ?? '', a.createdAt ?? ''));

        if (snapshots.length > 0 && row(await client.read(`${path}/status/current`)).lock === 'snapshot') {
            const newest = snapshots[0];
            snapshots[0] = new Snapshot(newest.id, newest.name, 'creating', null, null, newest.createdAt);
        }

        return snapshots;
    }

    async snapshot(integration: Integration, serverId: string, name: string): Promise<Snapshot> {
        const [client, node] = await this.locate(integration, serverId);
        const path = `nodes/${node}/qemu/${serverId}/snapshot`;
        const taken = values(await client.read(path)).map((s) => (isArrayValue(s) ? strval(s.name ?? '') : ''));
        const snapname = ProxmoxProvider.snapName(name, taken);
        await client.task('POST', path, { snapname, description: name });

        return new Snapshot(serverId + '-' + snapname, name, 'creating', null, null, now().toAtomString());
    }

    async deleteSnapshot(integration: Integration, snapshotId: string): Promise<void> {
        const m = /^(\d+)-([A-Za-z][A-Za-z0-9_-]*)$/.exec(snapshotId);
        if (m === null) throw new IntegrationFailed(Provider.t('Proxmox can’t find it. It may have been deleted there.'), IntegrationFailed.NOT_FOUND);
        const [, vmid, snapname] = m;
        const [client, node] = await this.locate(integration, vmid);
        await client.task('DELETE', `nodes/${node}/qemu/${vmid}/snapshot/${rawurlencode(snapname)}`);
    }

    // Proxmox only destroys a stopped VM. purge also takes it out of backup jobs, replication and HA.
    async delete(integration: Integration, id: string): Promise<void> {
        const [client, node, guest] = await this.locate(integration, id);
        if (guest.status !== 'stopped') {
            await this.waitFor(client, await client.task('POST', `nodes/${node}/qemu/${id}/status/stop`), 60);
        }
        await client.task('DELETE', `nodes/${node}/qemu/${id}?purge=1&destroy-unreferenced-disks=1`);
    }

    async runner(integration: Integration, id: string): Promise<string> {
        const [client, node, guest] = await this.locate(integration, id);
        const config = row(await client.read(`nodes/${node}/qemu/${id}/config`));
        if (!ProxmoxProvider.agentOn(config.agent ?? null)) return RunsCommandsState.NEVER;
        if (guest.status !== 'running') return RunsCommandsState.WAITING;
        try {
            await client.post(`nodes/${node}/qemu/${id}/agent/ping`);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;

            return e.reason === IntegrationFailed.PERMISSION ? RunsCommandsState.NEVER : RunsCommandsState.WAITING;
        }

        return RunsCommandsState.READY;
    }

    async run(integration: Integration, id: string, script: string): Promise<string> {
        const [client, node] = await this.locate(integration, id);
        const body = await client.post(`nodes/${node}/qemu/${id}/agent/exec`, { command: ['bash', '-s'], 'input-data': script });
        const pid = isArrayValue(body.data) ? body.data.pid : null;
        if (isNumeric(pid)) return strval(pid);

        throw new IntegrationFailed(Provider.t('The guest agent didn’t start the install. Run it on the VM yourself.'));
    }

    async ran(integration: Integration, id: string, handle: string): Promise<CommandRun | null> {
        const [client, node] = await this.locate(integration, id);
        const status = row(await client.read(`nodes/${node}/qemu/${id}/agent/exec-status`, { pid: handle }));
        if (!truthy(status.exited ?? false)) return null;

        return new CommandRun(intval(status.exitcode ?? 1), (strval(status['out-data'] ?? '') + '\n' + strval(status['err-data'] ?? '')).trim());
    }

    private client(integration: Integration): ProxmoxClient {
        const fingerprint = integration.credential('fingerprint');

        return new ProxmoxClient(
            ProxmoxClient.normalise(integration.credential('url')) ?? '',
            ProxmoxClient.token(integration.credential('token')) ?? '',
            fingerprint === '' ? null : ProxmoxClient.fingerprint(fingerprint),
        );
    }

    /** Every VM and container the token can see, templates too. */
    private async guests(client: ProxmoxClient): Promise<Row[]> {
        return values(await client.read('cluster/resources', { type: 'vm' })).filter(isArrayValue);
    }

    private async guest(client: ProxmoxClient, id: string): Promise<Row | null> {
        for (const guest of await this.guests(client)) {
            if (strval(guest.vmid ?? '') === id) return guest;
        }

        return null;
    }

    /** The client, node and listing of a VM ServerOS may change. */
    private async locate(integration: Integration, id: string): Promise<[ProxmoxClient, string, Row]> {
        const client = this.client(integration);
        const guest = /^\d+$/.test(id) ? await this.guest(client, id) : null;
        if (guest === null) throw new IntegrationFailed(Provider.t('That VM isn’t in Proxmox any more.'), IntegrationFailed.NOT_FOUND);
        if (guest.type !== 'qemu') throw new IntegrationFailed(Provider.t('ServerOS doesn’t change containers. Use Proxmox for that.'));

        return [client, strval(guest.node), guest];
    }

    private async power(integration: Integration, id: string, what: string): Promise<string | null> {
        const [client, node] = await this.locate(integration, id);

        return client.task('POST', `nodes/${node}/qemu/${id}/status/${what}`);
    }

    // Waits on a short task (a stop, a disk resize) before the next call, which Proxmox would refuse while it holds the lock.
    private async waitFor(client: ProxmoxClient, upid: string | null, seconds: number): Promise<void> {
        if (upid === null) return;
        const node = ProxmoxClient.nodeOfTask(upid);
        for (let waited = 0; node !== null && waited <= seconds; waited++) {
            const state = ProxmoxProvider.taskState(row(await client.read(`nodes/${node}/tasks/${rawurlencode(upid)}/status`)));
            if (state.state === ActionState.FAILED) throw new IntegrationFailed(Provider.t('Proxmox said: :message', { message: strval(state.error) }));
            if (state.state === ActionState.DONE) return;
            await sleepASecond();
        }
        throw new IntegrationFailed(Provider.t('Proxmox is taking too long. Check the task log in Proxmox.'), IntegrationFailed.UNAVAILABLE);
    }

    private static taskState(task: Row): ActionState {
        if (task.status !== 'stopped') return new ActionState(ActionState.RUNNING);
        const exit = strval(task.exitstatus ?? '');

        return exit === 'OK' || exit.startsWith('WARNINGS') ? new ActionState(ActionState.DONE) : new ActionState(ActionState.FAILED, exit.replace(/\.+$/, '') + '.');
    }

    private async toServer(integration: Integration, client: ProxmoxClient, guest: Row): Promise<Server> {
        const vmid = strval(guest.vmid ?? '');
        const type = strval(guest.type ?? 'qemu');
        const node = strval(guest.node ?? '');
        const [ipv4, ipv6] = guest.status === 'running' ? await this.addresses(integration, client, type, node, vmid) : [null, null];
        const lock = typeof guest.lock === 'string' ? guest.lock : null;
        const name = (guest.name ?? '') !== '' ? strval(guest.name) : type === 'lxc' ? `CT ${vmid}` : `VM ${vmid}`;
        let status: string;
        if (lock === 'clone' || lock === 'create') status = 'starting';
        else if (lock === 'destroyed') status = 'deleting';
        else if (lock !== null) status = 'other';
        else if (guest.status === 'running') status = 'running';
        else if (guest.status === 'stopped') status = 'off';
        else status = 'other';

        return new Server(
            vmid,
            name,
            status,
            type,
            type === 'lxc' ? Provider.t('Container') : Provider.t('VM'),
            intval(guest.maxcpu ?? 0),
            phpRound(floatval(guest.maxmem ?? 0) / GIB, 2),
            Math.round(floatval(guest.maxdisk ?? 0) / GIB),
            node,
            null,
            null,
            ipv4,
            ipv6,
            'x86',
        );
    }

    /**
     * A running guest's IPv4 and IPv6 address: from the QEMU guest agent, or the container's
     * interfaces, or the fixed address in its cloud-init. IPv6 is kept as a /128 so only that
     * address links a machine. Kept for five minutes, a minute when nothing was found.
     */
    private async addresses(integration: Integration, client: ProxmoxClient, type: string, node: string, vmid: string): Promise<[string | null, string | null]> {
        const key = `integrations:${integration.id}:proxmox:${vmid}:addresses`;
        const cached: unknown = await Cache.get(key);
        if (Array.isArray(cached)) return [(cached[0] as string | null) ?? null, (cached[1] as string | null) ?? null];

        const found: [string, string[]][] = [];
        try {
            if (type === 'lxc') {
                for (const iface of values(await client.read(`nodes/${node}/lxc/${vmid}/interfaces`))) {
                    if (isArrayValue(iface)) {
                        found.push([strval(iface.name ?? ''), [iface.inet ?? null, iface.inet6 ?? null].filter((ip): ip is string => typeof ip === 'string')]);
                    }
                }
            } else {
                const config = row(await client.read(`nodes/${node}/qemu/${vmid}/config`));
                if (ProxmoxProvider.agentOn(config.agent ?? null)) {
                    try {
                        for (const iface of values(row(await client.read(`nodes/${node}/qemu/${vmid}/agent/network-get-interfaces`)).result ?? [])) {
                            if (isArrayValue(iface)) {
                                found.push([
                                    strval(iface.name ?? ''),
                                    values(iface['ip-addresses'] ?? [])
                                        .map((a) => (isArrayValue(a) ? (a['ip-address'] ?? null) : null))
                                        .filter((ip): ip is string => typeof ip === 'string'),
                                ]);
                            }
                        }
                    } catch (e) {
                        if (!(e instanceof IntegrationFailed) || e.refusedCredentials()) throw e;
                    }
                }
                const ipconfig = strval(config.ipconfig0 ?? '');
                const v4 = /(?:^|,)ip=([0-9.]+)\//.exec(ipconfig);
                if (v4 !== null) found.push(['cloud-init', [v4[1]]]);
                const v6 = /(?:^|,)ip6=([0-9a-f:]+)\//i.exec(ipconfig);
                if (v6 !== null) found.push(['cloud-init', [v6[1]]]);
            }
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.refusedCredentials()) throw e;
        }

        let ipv4: string | null = null;
        let ipv6: string | null = null;
        for (const [name, ips] of found) {
            if (SKIP_INTERFACES.test(name)) continue;
            for (const raw of ips) {
                const ip = raw.split('/')[0];
                if (ipv4 === null && filterIp(ip, { v4: true }) && !ip.startsWith('127.') && !ip.startsWith('169.254.')) ipv4 = ip;
                if (ipv6 === null && filterIp(ip, { v6: true }) && ip !== '::1' && !ip.toLowerCase().startsWith('fe80')) ipv6 = ip + '/128';
            }
        }

        await Cache.put(key, [ipv4, ipv6], ipv4 === null && ipv6 === null ? now().addMinute() : now().addMinutes(5));

        return [ipv4, ipv6];
    }

    /** Cores for a VM, keeping its sockets when the count divides evenly. */
    private cpuChange(config: Row, cores: number): Row {
        if (cores === ProxmoxProvider.vcpus(config)) return {};
        const sockets = Math.max(1, intval(config.sockets ?? 1));
        if (sockets === 1) return { cores };
        if (cores % sockets === 0) return { cores: Math.trunc(cores / sockets) };

        return { cores, sockets: 1 };
    }

    private static vcpus(config: Row): number {
        return Math.max(1, intval(config.cores ?? 1)) * Math.max(1, intval(config.sockets ?? 1));
    }

    private static memoryMb(config: Row): number {
        const memory = strval(config.memory ?? '512');
        const m = /(?:^|current=)(\d+)/.exec(memory);

        return m !== null ? intval(m[1]) : 512;
    }

    /**
     * The disk it boots from and its size in GB: the first disk in its boot order that isn't a
     * CD drive or a cloud-init drive.
     */
    private static bootDisk(config: Row): [string, number] | null {
        const m = /(?:^|,)order=([^,]+)/.exec(strval(config.boot ?? ''));
        const order = m !== null ? m[1].split(';') : [];
        if (typeof config.bootdisk === 'string') order.push(config.bootdisk);
        const disks = Object.keys(config)
            .filter((key) => DISK_KEY.test(key))
            .sort(strnatcasecmp);

        for (const key of [...new Set([...order, ...disks])]) {
            const value = config[key] ?? null;
            if (typeof value !== 'string' || value.includes('media=cdrom') || value.includes('cloudinit')) continue;
            const s = /(?:^|,)size=(\d+(?:\.\d+)?)([KMGT]?)/.exec(value);
            if (s !== null) {
                const factor = s[2] === 'T' ? 1024 : s[2] === 'M' ? 1 / 1024 : s[2] === 'K' ? 1 / 1024 ** 2 : 1;

                return [key, Math.round(floatval(s[1]) * factor)];
            }
        }

        return null;
    }

    private static agentOn(value: unknown): boolean {
        let enabled: string | null = null;
        for (const part of strval(value ?? '').split(',')) {
            if (!part.includes('=')) enabled = part;
            else if (part.startsWith('enabled=')) enabled = part.slice(8);
        }

        return enabled !== null && ['1', 'yes', 'on', 'true'].includes(enabled);
    }

    private static hasCloudInit(config: Row): boolean {
        return Object.entries(config).some(([key, value]) => DISK_KEY.test(key) && typeof value === 'string' && value.includes('cloudinit'));
    }

    /**
     * A snapshot name Proxmox takes (a letter, then letters, digits, - and _, up to 40) from
     * what the person typed, not one the VM has already.
     */
    private static snapName(name: string, taken: string[]): string {
        let slug = name
            .toLowerCase()
            .replace(/[^a-z0-9_]+/g, '-')
            .replace(/^[-_]+|[-_]+$/g, '');
        slug = /^[a-z]/.test(slug) ? slug : 's-' + slug;
        slug = slug.replace(/-+$/, '').slice(0, 34);
        slug = slug.length < 2 ? 'snapshot' : slug;
        let candidate = slug;
        for (let n = 2; taken.includes(candidate); n++) candidate = `${slug}-${n}`;

        return candidate;
    }

    /**
     * The token's privileges that ServerOS uses and it doesn't have, from its effective
     * permissions. Running the install needs VM.Monitor before Proxmox VE 9 and
     * VM.GuestAgent.Unrestricted from 9 on.
     */
    private async missingPrivileges(client: ProxmoxClient, version: string): Promise<string[]> {
        let permissions: unknown;
        try {
            permissions = await client.read('access/permissions');
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.refusedCredentials()) throw e;

            return [];
        }
        const has = new Set<string>();
        for (const privileges of values(permissions)) {
            for (const [privilege, on] of Object.entries(row(privileges))) {
                if (intval(on) === 1) has.add(privilege);
            }
        }
        const agent = versionCompare(version, '9.0') >= 0 ? 'VM.GuestAgent.Unrestricted' : 'VM.Monitor';

        return [...PRIVILEGES, agent].filter((privilege) => !has.has(privilege));
    }
}

/** Sleep::for(1)->second(), through the Sleep facade (tests fake the `sleep` binding). */
async function sleepASecond(): Promise<void> {
    await Sleep.usleep(1_000_000);
}
