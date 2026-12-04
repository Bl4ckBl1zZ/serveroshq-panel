/**
 * App\Support\Integrations\Tailscale\TailscaleInstall: how Tailscale gets onto a machine.
 * The daemon only runs commands inside containers, so ServerOS deploys Tailscale's own
 * image on the host's network with kernel networking (/dev/net/tun, NET_ADMIN): the
 * machine itself gets the tailnet address, and the container keeps its state in a volume,
 * so it stays on the tailnet across restarts. The one-off key goes in as TS_AUTHKEY when
 * the job is sent and is never stored.
 */
import { createHash } from 'node:crypto';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { rtrim, trim } from '@/server/laravel/php';
import type { Machine } from '@/server/models/Machine';
import { Placement } from '@/server/support/Projects/Placement';

type Json = Record<string, unknown>;

function list(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return value !== null && typeof value === 'object' ? Object.values(value) : [];
}

function isRecord(value: unknown): value is Json {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class TailscaleInstall {
    static readonly SERVICE = 'tailscale';
    static readonly CONTAINER = 'serveros-tailscale';
    static readonly KEY_ENV = 'TS_AUTHKEY';
    static readonly INSTALL_SCRIPT = 'https://tailscale.com/install.sh';

    static image(): string {
        const image = config('services.tailscale.image');
        return typeof image === 'string' && /^[a-z0-9][a-z0-9._/:@-]*$/i.test(image) ? image : 'tailscale/tailscale:stable';
    }

    static keyMinutes(): number {
        return Math.max(5, Math.min(60, Math.trunc(Number(config('services.tailscale.key_minutes') ?? 15)) || 0));
    }

    /** The machine's name as a DNS label, which is what Tailscale calls it. */
    static hostname(machine: Machine): string {
        let label = trim(Str.ascii(machine.name).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-'), '-');
        label = rtrim(label.slice(0, 63), '-');

        return label === '' ? 'machine-' + machine.id : label;
    }

    static extraArgs(tags: string[]): string {
        return tags.length === 0 ? '' : '--advertise-tags=' + tags.join(',');
    }

    static compose(): string {
        const image = TailscaleInstall.image();
        const container = TailscaleInstall.CONTAINER;

        return `services:
  tailscale:
    image: ${image}
    container_name: ${container}
    network_mode: host
    restart: unless-stopped
    environment:
      TS_AUTHKEY: \${TS_AUTHKEY:-}
      TS_HOSTNAME: \${TS_HOSTNAME}
      TS_EXTRA_ARGS: \${TS_EXTRA_ARGS:-}
      TS_STATE_DIR: /var/lib/tailscale
      TS_USERSPACE: "false"
      TS_AUTH_ONCE: "true"
      TS_ACCEPT_DNS: "false"
    volumes:
      - state:/var/lib/tailscale
    devices:
      - /dev/net/tun:/dev/net/tun
    cap_add:
      - NET_ADMIN
      - NET_RAW
volumes:
  state:
`;
    }

    /** The deploy job, without the key: DaemonJobQueue adds it as the job is sent. */
    static job(hostname: string, tags: string[]): Json {
        const compose = TailscaleInstall.compose();
        const env: Record<string, string> = {};
        if (hostname !== '') env.TS_HOSTNAME = hostname;
        const extra = TailscaleInstall.extraArgs(tags);
        if (extra !== '') env.TS_EXTRA_ARGS = extra;

        return {
            type: 'deploy',
            service: TailscaleInstall.SERVICE,
            repo: '',
            commit: createHash('sha1').update('tailscale\n' + compose, 'utf8').digest('hex'),
            files: { 'compose.yaml': compose },
            compose_file: 'compose.yaml',
            dockerfile: null,
            env,
            health: null,
            domains: [],
            port: null,
            snapshot_before: false,
        };
    }

    /** The container ServerOS runs Tailscale in, as the machine reported it. */
    static container(machine: Machine): Json | null {
        for (const service of Placement.containers(machine, TailscaleInstall.SERVICE)) {
            if (String((service as Json).key ?? '').startsWith('docker:')) return service as Json;
        }
        for (const service of list((machine.inventory as Json | null)?.services)) {
            if (isRecord(service) && (service.name ?? null) === TailscaleInstall.CONTAINER && String(service.key ?? '').startsWith('docker:')) return service;
        }

        return null;
    }

    /** Tailscale already runs on the machine, put there some other way than by ServerOS. */
    static native(machine: Machine): boolean {
        if (TailscaleInstall.container(machine) !== null) return false;
        for (const service of list((machine.inventory as Json | null)?.services)) {
            if (isRecord(service) && ['systemd:tailscaled.service', 'systemd:tailscaled'].includes(service.key as string)) return true;
        }
        for (const iface of list((machine.facts as Json | null)?.interfaces)) {
            if (isRecord(iface) && String(iface.name ?? '').startsWith('tailscale')) return true;
        }

        return false;
    }

    /** What to run on the machine instead, with a one-off key. */
    static joinCommands(key: string, hostname: string, tags: string[], installed: boolean): string[] {
        let up = 'sudo tailscale up --auth-key=' + key + ' --hostname=' + hostname;
        if (tags.length > 0) up += ' ' + TailscaleInstall.extraArgs(tags);

        return installed ? [up] : ['curl -fsSL ' + TailscaleInstall.INSTALL_SCRIPT + ' | sh', up];
    }

    static leaveCommands(machine: Machine): string[] {
        if (TailscaleInstall.container(machine) === null) return ['sudo tailscale logout'];

        return [
            'sudo docker exec ' + TailscaleInstall.CONTAINER + ' tailscale logout',
            'sudo docker rm -f ' + TailscaleInstall.CONTAINER,
            'sudo docker volume rm ' + TailscaleInstall.CONTAINER + '_state',
        ];
    }
}
