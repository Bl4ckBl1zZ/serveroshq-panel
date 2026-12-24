/** tests/Feature/WholeTarTest.php */
import { randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { wholeTar } from '@/server/support/Updates/WholeTar';

const octal = (size: number) => size.toString(8).padStart(11, '0') + '\0';
const GIB_8 = 8 * 1024 ** 3;

/** A tar header for `name`, with `size` as its raw 12-byte size field. */
function tarHeader(name: string, type: string, size: string | Buffer): Buffer {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'latin1');
    header.write('0000644\0' + '0000000\0'.repeat(2), 100, 'latin1');
    header.set(typeof size === 'string' ? Buffer.from(size, 'latin1') : size, 124);
    header.write('00000000000\0' + ' '.repeat(8) + type, 136, 'latin1');
    header.write('ustar\x0000', 257, 'latin1');
    header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');

    return header;
}

function tarEntry(name: string, type: string, data: string | Buffer): Buffer {
    const bytes = Buffer.from(data as string, 'latin1');

    return Buffer.concat([tarHeader(name, type, octal(bytes.length)), bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512)]);
}

const paxHeader = (records: string, type = 'x') => tarEntry('PaxHeader/database.dump', type, records);

function paxRecord(key: string, value: string): string {
    const rest = ` ${key}=${value}\n`;
    let length = rest.length + 1;
    while ((length + rest).length !== length) length++;

    return length + rest;
}

/** 2048 bytes that start with two empty blocks: read with the wrong size, they end the tar there. */
const tarData = () => Buffer.concat([Buffer.alloc(1024), randomBytes(1024)]);
const tarEnd = Buffer.alloc(1024);

/** A size field in base-256, as GNU tar writes it. */
function base256(size: bigint): Buffer {
    const field = Buffer.from(size.toString(16).padStart(24, '0'), 'hex');
    field[0] |= 0x80;

    return field;
}

async function isWholeTar(...blocks: Buffer[]): Promise<boolean> {
    const bytes = Buffer.concat(blocks);
    // Every split of the input has to give the same answer.
    const answers = new Set<boolean>();
    for (const step of [700, 512, bytes.length]) {
        const out: Uint8Array[] = [];
        try {
            for await (const piece of wholeTar((async function* () {
                for (let at = 0; at < bytes.length; at += step) yield bytes.subarray(at, at + step);
            })())) out.push(piece);
            expect(Buffer.concat(out).equals(bytes)).toBe(true);
            answers.add(true);
        } catch (e) {
            expect((e as Error).message).toBe('The backup from the server is incomplete or damaged, so it wasn’t sent.');
            answers.add(false);
        }
    }
    expect(answers.size).toBe(1);

    return answers.has(true);
}

test('a pax header gives the size of the file after it, as for one of 8 GiB or more', async () => {
    const data = tarData();
    const pax = (size: string) => paxHeader(paxRecord('path', 'database.dump') + paxRecord('size', size));
    // A size too big for the header leaves 0 there; the pax header has the real one.
    const file = tarHeader('database.dump', '0', octal(0));

    expect(await isWholeTar(pax('2048'), file, data, tarEnd)).toBe(true);
    expect(await isWholeTar(file, data, tarEnd)).toBe(false);
    expect(await isWholeTar(pax('2048'), file, data.subarray(0, 1536), tarEnd)).toBe(false);
    expect(await isWholeTar(pax(String(GIB_8)), file, data, tarEnd)).toBe(false);
    // Only for the next file: an empty one after it stays empty.
    expect(await isWholeTar(pax('2048'), file, data, tarHeader('empty', '0', octal(0)), tarEnd)).toBe(true);
    // An empty size takes back the one before it, so the header's own counts.
    expect(await isWholeTar(paxHeader(paxRecord('size', '4096') + paxRecord('size', '')), tarEntry('database.dump', '0', data), tarEnd)).toBe(true);
    expect(await isWholeTar(paxHeader(''), tarEntry('database.dump', '0', data), tarEnd)).toBe(true);
});

test('a pax header that can’t be read turns the tar down, even when the file’s own size is right', async () => {
    const file = tarEntry('database.dump', '0', tarData());
    const comment = (length: number) => {
        let n = length - 20;
        while (paxRecord('comment', 'a'.repeat(n)).length < length) n++;

        return paxRecord('comment', 'a'.repeat(n));
    };

    expect(await isWholeTar(paxHeader(paxRecord('size', '2048')), file, tarEnd)).toBe(true);
    expect(comment(1024 * 1024)).toHaveLength(1024 * 1024);
    expect(await isWholeTar(paxHeader(comment(1024 * 1024)), file, tarEnd)).toBe(true);
    // Bigger than any backup's pax header is.
    expect(await isWholeTar(paxHeader(comment(1024 * 1024 + 1)), file, tarEnd)).toBe(false);
    const bad = [paxRecord('size', 'abc'), paxRecord('size', '-1'), paxRecord('size', '2048abc'), paxRecord('size', '+2048'), '5 a=b\n', '13 size=2048X', paxRecord('path', 'a') + '12 path=a'];
    for (const records of bad) expect(await isWholeTar(paxHeader(records), file, tarEnd), records).toBe(false);
});

test('a base-256 size, as GNU tar writes for 8 GiB or more, is read', async () => {
    const data = tarData();
    const file = (size: number) => tarHeader('database.dump', '0', base256(BigInt(size)));

    expect(await isWholeTar(file(2048), data, tarEnd)).toBe(true);
    expect(await isWholeTar(file(2048), data.subarray(0, 1536), tarEnd)).toBe(false);
    expect(await isWholeTar(file(GIB_8), data, tarEnd)).toBe(false);
});

test('a size too big to add the padding to is turned down, not overflowed', async () => {
    // 2^64 + 2048: cut to 64 bits, it would read as 2048.
    expect(await isWholeTar(tarHeader('database.dump', '0', base256(2n ** 64n + 2048n)), tarData(), tarEnd)).toBe(false);

    const max = 2n ** 63n - 1n;
    const safe = BigInt(Number.MAX_SAFE_INTEGER);
    const binary = (size: bigint) => tarHeader('database.dump', '0', base256(size));
    const pax = (size: bigint) => Buffer.concat([paxHeader(paxRecord('size', String(size))), tarHeader('database.dump', '0', octal(0))]);
    const headers = [...[max, max - 510n, max - 511n, 2n ** 95n - 1n, safe, safe + 2n].map(binary), ...[max, 99999999999999999999n, max - 511n, safe, safe + 2n].map(pax)];
    for (const header of headers) expect(await isWholeTar(header, randomBytes(512), tarEnd)).toBe(false);
});

test('GNU long names and pax headers aren’t counted as files', async () => {
    const longName = tarEntry('././@LongLink', 'L', 'a/'.repeat(80) + 'database.dump\0');
    const pax = paxHeader(paxRecord('path', 'database.dump'));
    // A size in a global header is ignored.
    const global = paxHeader(paxRecord('comment', 'made by a test') + paxRecord('size', '4096'), 'g');
    const file = tarEntry('database.dump', '0', tarData());

    expect(await isWholeTar(longName, tarEnd)).toBe(false);
    expect(await isWholeTar(pax, tarEnd)).toBe(false);
    expect(await isWholeTar(global, tarEnd)).toBe(false);
    expect(await isWholeTar(longName, file, tarEnd)).toBe(true);
    expect(await isWholeTar(global, pax, file, tarEnd)).toBe(true);
    expect(await isWholeTar(file, global, tarEnd)).toBe(true);
    // A long name with its file cut off after a whole file is still cut short.
    expect(await isWholeTar(file, longName, tarEnd)).toBe(false);
});
