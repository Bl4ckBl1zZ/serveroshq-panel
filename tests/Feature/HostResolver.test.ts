/** tests/Feature/HostResolverTest.php */
import { expect, test } from 'vitest';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { config, pestTest } from '@tests/harness';

function resolverWithDns(answers: Record<string, string[]>): HostResolver {
    return new (class extends HostResolver {
        protected override async addresses(host: string): Promise<string[]> {
            return answers[host] ?? [];
        }
    })();
}

pestTest(
    'addresses inside private, shared, translated and special ranges are refused',
    {
        loopback: ['127.0.0.1'],
        private: ['10.1.2.3'],
        metadata: ['169.254.169.254'],
        'cgnat start': ['100.64.0.1'],
        tailscale: ['100.100.100.100'],
        'cgnat end': ['100.127.255.254'],
        benchmarking: ['198.18.0.1'],
        ietf: ['192.0.0.1'],
        multicast: ['224.0.0.251'],
        broadcast: ['255.255.255.255'],
        unspecified: ['0.0.0.0'],
        'v6 loopback': ['::1'],
        'v6 unspecified': ['::'],
        'unique local': ['fd12:3456::1'],
        'v6 link local': ['fe80::1'],
        'v6 multicast': ['ff02::1'],
        nat64: ['64:ff9b::a9fe:a9fe'],
        'local nat64': ['64:ff9b:1::a9fe:a9fe'],
        '6to4': ['2002:a9fe:a9fe::1'],
        teredo: ['2001:0:a9fe:a9fe::1'],
        mapped: ['::ffff:169.254.169.254'],
        'mapped long form': ['0:0:0:0:0:ffff:7f00:1'],
        translated: ['::ffff:0:a9fe:a9fe'],
        compatible: ['::a9fe:a9fe'],
    },
    async (ip: string) => {
        expect(new HostResolver().allowed(ip)).toBe(false);
        expect(await resolverWithDns({ 'sneaky.example.com': [ip] }).resolve('sneaky.example.com')).toEqual([]);
    },
);

test('public addresses resolve, IPv4 first', async () => {
    expect(await resolverWithDns({ 'shop.example.com': ['2606:4700::1111', '93.184.215.14'] }).resolve('shop.example.com')).toEqual(['93.184.215.14', '2606:4700::1111']);
    expect(await new HostResolver().resolve('8.8.8.8')).toEqual(['8.8.8.8']);
    expect(await new HostResolver().resolve('[2606:4700::1111]')).toEqual(['2606:4700::1111']);
});

test('one private answer among public ones refuses the whole name', async () => {
    expect(await resolverWithDns({ 'mixed.example.com': ['93.184.215.14', '100.101.5.7'] }).resolve('mixed.example.com')).toEqual([]);
});

test('private targets are only ever allowed on a self-hosted install', async () => {
    config({ 'monitors.allow_private': true });
    const dnsAnswers = resolverWithDns({ 'minio.lan.example': ['192.168.1.20'] });

    expect(dnsAnswers.allowed('10.0.0.5')).toBe(false);
    expect(await dnsAnswers.resolve('minio.lan.example')).toEqual([]);
    expect(await dnsAnswers.resolveOnLan('minio.lan.example')).toEqual([]);

    config({ 'serveros.edition': 'self-hosted' });
    expect(dnsAnswers.allowed('10.0.0.5')).toBe(true);
    expect(await dnsAnswers.resolve('minio.lan.example')).toEqual(['192.168.1.20']);

    config({ 'monitors.allow_private': false });
    expect(await dnsAnswers.resolve('minio.lan.example')).toEqual([]);
    expect(await dnsAnswers.resolveOnLan('minio.lan.example')).toEqual(['192.168.1.20']);
});
