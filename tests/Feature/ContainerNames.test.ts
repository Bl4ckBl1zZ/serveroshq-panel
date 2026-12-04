/** tests/Feature/ContainerNamesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import type { Machine } from '@/server/models/Machine';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ContainerNames } from '@/server/support/Deploys/ContainerNames';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { MachineFactory } from '@tests/factories';

function pteroContainer(image: string, kind = 'app', name = '10279aa4-91dd-4187-a5d6-3231719a725d'): Record<string, unknown> {
    return {
        key: 'docker:' + crypto.createHash('md5').update(name + image).digest('hex').slice(0, 12),
        name,
        kind,
        details: { image, mounts: '/var/lib/serveros/volumes/x:/home/container' },
    };
}

test('images say what a container runs', () => {
    expect(ContainerNames.fromImage('5140/discord-egg:latest')).toBe('Discord egg');
    expect(ContainerNames.fromImage('ghcr.io/pterodactyl/yolks:java_17')).toBe('Java 17');
    expect(ContainerNames.fromImage('ghcr.io/pterodactyl/yolks:java_17', 'game_server')).toBe('Minecraft');
    expect(ContainerNames.fromImage('ghcr.io/ptero-eggs/yolks:nodejs_22')).toBe('Node.js 22');
    expect(ContainerNames.fromImage('mysql:8')).toBe('MySQL');
    expect(ContainerNames.fromImage('postgres:16@sha256:abc123')).toBe('PostgreSQL');
    expect(ContainerNames.fromImage('sha256:abcdef')).toBeNull();
    expect(ContainerNames.fromImage('')).toBeNull();
});

test('containers named by a UUID go by what they run, with the UUID’s first block', () => {
    expect(ContainerNames.found(pteroContainer('5140/discord-egg:latest'))).toBe('Discord egg · 10279aa4');
    expect(ContainerNames.found(pteroContainer('ghcr.io/pterodactyl/yolks:java_17', 'game_server', 'df37c8dd-ac9e-4ff9-bdec-24e559e4b81d'))).toBe('Minecraft · df37c8dd');

    expect(ContainerNames.found({ key: 'docker:x', name: 'mc', details: { image: 'itzg/minecraft-server', mounts: '/run/wings/machine-id/x:/etc/machine-id' } })).toBe('Minecraft server');

    expect(ContainerNames.found({ key: 'docker:y', name: 'serveros-shop-db-1', details: { image: 'postgres:16' } })).toBeNull();
    expect(ContainerNames.found({ key: 'systemd:nginx.service', name: '10279aa4-91dd-4187-a5d6-3231719a725d', details: {} })).toBeNull();
});

test('the panel shows the found name unless someone named it', async () => {
    const machine = await MachineFactory.new().create();
    const bot = pteroContainer('5140/discord-egg:latest');
    await machine.forceFill({ inventory: { services: [bot] } }).save();

    expect((await AppReleases.visible(machine))[0].found).toBe('Discord egg · 10279aa4');
    expect(ServiceLabels.display(machine, bot)).toBe('Discord egg · 10279aa4');

    await ServiceLabels.set(machine, bot, 'Discord bot');
    expect(ServiceLabels.display((await machine.fresh()) as Machine, bot)).toBe('Discord bot');
});
