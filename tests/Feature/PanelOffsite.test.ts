import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { Sleep } from '@/server/laravel/sleep';
import { openBackup } from '@/server/console/commands/PanelBackupDecrypt';
import { S3Bucket } from '@/server/support/Backups/S3Bucket';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { PanelBackupCipher as cipher } from '@/server/support/Updates/PanelBackupCipher';
import { PanelOffsite } from '@/server/support/Updates/PanelOffsite';
import { FakeS3Bucket } from '@tests/Support/FakeS3Bucket';

const stamp = '20261219-120000';
const prefix = 'team/serveros-panel/install/';
function sender(size: number) {
    const resolver = new class extends HostResolver {
        protected override async addresses() { return ['52.95.150.10']; }
    }();
    const bucket = new S3Bucket({ endpoint: 'storage.example.com', region: 'auto', bucket: 'panel-test', access_key: 'test', secret_key: 'test', path_style: false, prefix: 'team' }, resolver);
    return new PanelOffsite(bucket, 'install', size);
}

function archive() {
    const tar = Buffer.alloc(512 + 131072 + 1024);
    tar.write('database.dump');
    tar.write('00000400000', 124);
    tar.fill(32, 148, 156);
    tar.write(tar.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    tar.write('private database contents', 512);
    return tar;
}

test.each([4096, 200000])('uploads an encrypted tar in parts of %i bytes and opens it with the console', async (size) => {
    const fake = FakeS3Bucket.fake();
    const { key, public: pk } = await cipher.makeKey();
    expect(await cipher.publicKeyOf(key)).toBe(pk);
    const tar = archive();
    const target = sender(size);
    const sent = await target.send(Readable.from([tar.subarray(0, 3), tar.subarray(3)]), pk, stamp);
    const data = Buffer.from(fake.objects[sent.key], 'latin1');
    expect(sent.key).toBe(prefix + stamp + '.tar.enc');
    expect(data.length).toBe(sent.bytes);
    expect(data.includes('private database contents')).toBe(false);
    expect(fake.requests.length > 1).toBe(size < tar.length);
    const input = Readable.from([Buffer.from(key.slice(0, 4)), Buffer.concat([Buffer.from(key.slice(4) + '\n'), data])]);
    expect((await buffer(openBackup(input))).equals(tar)).toBe(true);
    await expect(buffer(cipher.decrypt(Readable.from(data), (await cipher.makeKey()).key))).rejects.toThrow('another recovery key');
    for (const invalid of [data.subarray(0, -1), Buffer.concat([data, Buffer.alloc(1)])]) {
        await expect(buffer(cipher.decrypt(Readable.from(invalid), key))).rejects.toThrow();
    }
    await target.discard(stamp);
    expect(fake.objects).toEqual({});
});

test('a tar cut inside a zero-filled dump and a failed part both abort without publishing', async () => {
    const fake = FakeS3Bucket.fake();
    const { public: pk } = await cipher.makeKey();
    const target = sender(4096);
    await expect(target.send(Readable.from(archive().subarray(0, -1025)), pk, stamp)).rejects.toThrow('incomplete');
    fake.fail = (_, query) => {
        if (query.partNumber === '2') throw new Error('part failed');
        return null;
    };
    await expect(target.send(Readable.from(archive()), pk, stamp)).rejects.toThrow();
    expect(fake.requests.filter((r) => r.startsWith('DELETE'))).toHaveLength(2);
    expect(fake.uploads).toEqual({});
    expect(fake.objects).toEqual({});
});

test('retrying multipart completion does not upload the parts again', async () => {
    Sleep.fake();
    const fake = FakeS3Bucket.fake();
    const { public: pk } = await cipher.makeKey();
    let finishes = 0;
    fake.fail = (request, query) => {
        if (request.method() === 'POST' && query.uploadId && ++finishes === 1) return Http.response('unavailable', 503);
        return null;
    };
    await sender(65536).send(Readable.from(archive()), pk, stamp);
    expect(finishes).toBe(2);
    expect(fake.requests.filter((r) => r.startsWith('PUT'))).toHaveLength(3);
    expect(fake.requests.some((r) => r.startsWith('DELETE'))).toBe(false);
});

test('retention only touches this install’s backups after seeing the new object', async () => {
    const fake = FakeS3Bucket.fake();
    const target = sender(4096);
    const old = prefix + '20261218-120000.tar.enc';
    const other = 'team/serveros-panel/other/20261217-120000.tar.enc';
    const unrelated = prefix + 'notes.txt';
    fake.objects = { [old]: 'old', [other]: 'other', [unrelated]: 'keep' };
    await expect(target.finish(stamp, 1)).rejects.toThrow('missing');
    expect(fake.objects[old]).toBe('old');
    const sent = prefix + stamp + '.tar.enc';
    fake.objects[sent] = 'new';
    expect(await target.finish(stamp, 1)).toBe(1);
    expect(fake.objects).toEqual({ [sent]: 'new', [other]: 'other', [unrelated]: 'keep' });
});
