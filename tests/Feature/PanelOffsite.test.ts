import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { expect, test } from 'vitest';
import { ConnectionException, type FakeValue, Http, type Request } from '@/server/httpClient';
import { Sleep } from '@/server/laravel/sleep';
import { openBackup } from '@/server/console/commands/PanelBackupDecrypt';
import { S3Bucket } from '@/server/support/Backups/S3Bucket';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { PanelBackupCipher as cipher } from '@/server/support/Updates/PanelBackupCipher';
import { PanelOffsite } from '@/server/support/Updates/PanelOffsite';
import { FakeS3Bucket } from '@tests/Support/FakeS3Bucket';

const stamp = '20261219-120000';
const prefix = 'team/serveros-panel/install/';
function sender(size?: number, prefix = 'team') {
    const resolver = new class extends HostResolver {
        protected override async addresses() { return ['52.95.150.10']; }
    }();
    const bucket = new S3Bucket({ endpoint: 'storage.example.com', region: 'auto', bucket: 'panel-test', access_key: 'test', secret_key: 'test', path_style: false, prefix }, resolver);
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

test('a backup that does not open says why', async () => {
    const { key, public: pk } = await cipher.makeKey();
    const data = await buffer(cipher.encrypt(Readable.from([Buffer.alloc(65536, 1), Buffer.alloc(10, 2)]), pk));
    const open = (bytes: Buffer, recovery = key) => buffer(cipher.decrypt(Readable.from([bytes]), recovery));
    const changed = (at: number) => {
        const copy = Buffer.from(data);
        copy[at] ^= 1;
        return copy;
    };
    const frame = 65536 + 17;

    expect((await open(data)).length).toBe(65546);
    await expect(open(data, (await cipher.makeKey()).key)).rejects.toThrow(`This backup was locked with another recovery key (${cipher.fingerprint(pk)}). Use the key that was made for it.`);
    await expect(open(data, 'nonsense')).rejects.toThrow('That isn’t a recovery key.');
    await expect(open(Buffer.from('a plain tar'))).rejects.toThrow('This isn’t an encrypted ServerOS backup.');
    await expect(open(changed(20))).rejects.toThrow('The recovery key doesn’t open this backup.');
    await expect(open(changed(200))).rejects.toThrow('The backup is damaged, or was changed after it was made.');
    for (const cut of [117, 117 + frame]) await expect(open(data.subarray(0, cut))).rejects.toThrow('The backup ends early: it’s incomplete.');
    await expect(open(data.subarray(0, 117 + frame + 5))).rejects.toThrow('The backup is damaged, or was changed after it was made.');
    // A last frame of full size, so what follows it is read as a frame of its own.
    const full = await buffer(cipher.encrypt(Readable.from([Buffer.alloc(65536, 1)]), pk));
    await expect(open(Buffer.concat([full, Buffer.alloc(1)]))).rejects.toThrow('The backup has more after its end, so it was changed after it was made.');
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

const open = async (data: string, key: string) => buffer(cipher.decrypt(Readable.from(Buffer.from(data, 'latin1')), key));

test('a backup that was sent is discarded alone, and every other object stays', async () => {
    const fake = FakeS3Bucket.fake();
    const { key, public: pk } = await cipher.makeKey();
    const others = {
        [prefix + '20261101-031700.tar.enc']: 'an older backup',
        [prefix + 'notes.txt']: 'not a backup',
        'team/serveros-panel/install0/20261203-031700.tar.enc': 'another install, same name',
        'team/acme/game-box/docker-mc/snapshot.tar.gz': 'a machine backup',
    };
    fake.objects = { ...others };
    const target = sender(65536);
    const kept = await target.send(Readable.from([archive()]), pk, '20261202-031700');
    const sent = await target.send(Readable.from([archive()]), pk, '20261203-031700');
    expect(Object.keys(fake.objects)).toHaveLength(6);
    expect(fake.objects[sent.key]).toBeDefined();

    fake.requests = [];
    await target.discard('20261203-031700');

    expect(fake.requests).toEqual(['DELETE /' + prefix + '20261203-031700.tar.enc']);
    expect(fake.objects).toEqual({ ...others, [kept.key]: expect.any(String) });
    expect((await open(fake.objects[kept.key], key)).equals(archive())).toBe(true);
});

test('discarding a backup that isn’t there removes nothing and isn’t an error', async () => {
    const fake = FakeS3Bucket.fake();
    const before = {
        [prefix + '20261202-031700.tar.enc']: 'a backup',
        'team/serveros-panel/install0/20261203-031700.tar.enc': 'another install, same name',
    };
    fake.objects = { ...before };

    // Without a prefix the key starts at the folder, and S3 answers 204 for a key that isn't there.
    await sender(undefined, '').discard('20261203-031700');
    expect(fake.requests).toEqual(['DELETE /serveros-panel/install/20261203-031700.tar.enc']);

    await sender().discard('20261203-031700');
    expect(fake.objects).toEqual(before);
});

test('a backup is only discarded by its own name, and the bucket’s errors are said, not swallowed', async () => {
    Sleep.fake();
    const fake = FakeS3Bucket.fake();
    const key = prefix + '20261203-031700.tar.enc';
    fake.objects = { [key]: 'a backup' };
    const target = sender();

    // Not a backup's name: nothing is asked of the bucket, so a folder or a path can't be removed.
    for (const name of ['../etc', '20261203-031700.tar.enc', '20261203', '', '*']) {
        await expect((async () => target.discard(name))()).rejects.toThrow(`${name} isn’t a backup’s name.`);
    }
    expect(fake.requests).toEqual([]);

    const answers: [() => FakeValue, string][] = [
        [() => Http.response('<Error><Code>AccessDenied</Code></Error>', 403), 'The keys can\'t write to panel-test.'],
        [() => Http.response('<Error><Code>NoSuchBucket</Code></Error>', 404), 'There\'s no bucket called panel-test there.'],
        [() => { throw new ConnectionException('timed out'); }, 'Couldn\'t reach storage.example.com.'],
    ];
    for (const [answer, said] of answers) {
        fake.fail = answer;
        await expect(target.discard('20261203-031700')).rejects.toThrow(said);
    }

    // Each failed answer left the backup where it was.
    expect(fake.objects).toEqual({ [key]: 'a backup' });
});

test('starting an upload is tried again, like each part', async () => {
    Sleep.fake();
    const fake = FakeS3Bucket.fake();
    const { key, public: pk } = await cipher.makeKey();
    let starts = 0;
    fake.fail = (_, query) => (query.uploads !== undefined && ++starts === 1 ? Http.response('<Error><Code>InternalError</Code></Error>', 500) : null);

    const sent = await sender(65536).send(Readable.from([archive()]), pk, stamp);
    expect((await open(fake.objects[sent.key], key)).equals(archive())).toBe(true);
    expect(starts).toBe(2);
    expect(fake.requests.some((r) => r.startsWith('DELETE'))).toBe(false);
});

test('an upload that finished while its answer was lost counts as sent, and isn’t called off', async () => {
    Sleep.fake();
    const fake = FakeS3Bucket.fake();
    const { key: secret, public: pk } = await cipher.makeKey();
    const target = sender(65536);
    const key = prefix + '20261203-031700.tar.enc';
    const finish = `POST /${key}?uploadId=upload-0`;
    const finishes = () => fake.requests.filter((r) => r === finish).length;
    fake.fail = (request) => {
        if (fake.requests.at(-1) !== finish || finishes() > 1) return null;
        // The bucket puts the parts together, but its answer never arrives; trying again gets NoSuchUpload.
        fake.objects[key] = Object.values(fake.uploads['upload-0']).join('');
        delete fake.uploads['upload-0'];

        return Http.failedConnection()(request);
    };

    const sent = await target.send(Readable.from([archive()]), pk, '20261203-031700');
    expect(sent.key).toBe(key);
    expect((await open(fake.objects[key], secret)).equals(archive())).toBe(true);
    expect(finishes()).toBe(3);
    expect(fake.requests.some((r) => r.startsWith('GET '))).toBe(true);
    expect(fake.requests.some((r) => r.startsWith('DELETE'))).toBe(false);

    // Finishing fails every time and the backup isn't there at its size: the upload is called
    // off, with finishing's own error, even when the list fails too.
    const next = prefix + '20261204-031700.tar.enc';
    const finishFails = (request: Request, query: Record<string, string>) =>
        request.method() === 'POST' && query.uploadId !== undefined ? Http.response('<Error><Code>InternalError</Code></Error>', 500) : null;
    const cases: [Record<string, string>, typeof fake.fail][] = [
        [{ [next + '.old']: 'x'.repeat(sent.bytes) }, finishFails],
        [{ [next]: 'an older one, of another size' }, finishFails],
        [{}, (request, query) => (request.method() === 'GET' ? Http.response('<Error><Code>AccessDenied</Code></Error>', 403) : finishFails(request, query))],
    ];
    for (const [there, fail] of cases) {
        fake.objects = { ...there };
        fake.requests = [];
        fake.fail = fail;
        await expect(target.send(Readable.from([archive()]), pk, '20261204-031700')).rejects.toThrow('The storage answered HTTP 500');
        expect(fake.objects).toEqual(there);
        expect(fake.requests).toContain('GET /?list-type=2&prefix=' + encodeURIComponent(next));
        expect(fake.requests.some((r) => r.startsWith(`DELETE /${next}?uploadId=`))).toBe(true);
        expect(fake.uploads).toEqual({});
    }
});

test('discarding a backup is tried again, so one passing error doesn’t leave it there', async () => {
    Sleep.fake();
    const fake = FakeS3Bucket.fake();
    const key = prefix + '20261203-031700.tar.enc';
    fake.objects = { [key]: 'a backup' };
    fake.fail = () => (fake.requests.length === 1 ? Http.response('<Error><Code>ServiceUnavailable</Code></Error>', 503) : null);

    await sender().discard('20261203-031700');
    expect(fake.objects).toEqual({});
    expect(fake.requests).toEqual([`DELETE /${key}`, `DELETE /${key}`]);
});
