/**
 * Illuminate\Http\UploadedFile::fake().
 *
 *   await actingAs(user).call('POST', route('profile.avatar.update'), {}, {}, { avatar: UploadedFile.fake().image('me.png') });
 *
 * Files go in call()'s fifth argument (post() only sends fields).
 * `->size($kb)` (the size the file reports, content unchanged) is `.reportingSize(kb)`,
 * since `size` is the byte count property here.
 * image() always writes PNG bytes (PHP writes JPEG for a .jpg name); the type checks
 * look at the content, so a stored picture gets `.png`.
 */
import zlib from 'node:zlib';
import type { UploadedFile as Upload } from '@/server/http/Request';

const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

function crc(b: Buffer): number {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
}

/** A black RGB PNG of the given size (FileFactory::image draws one with GD). */
export function pngBytes(width = 10, height = 10): Uint8Array {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const raw = Buffer.alloc((width * 3 + 1) * height);
    return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

export interface FakeUpload extends Upload {
    /** UploadedFile::fake()->...->size($kilobytes): report this size, keep the content. */
    reportingSize(kilobytes: number): FakeUpload;
}

function file(name: string, type: string, bytes: Uint8Array, reported: number | null = null): FakeUpload {
    return {
        name,
        type,
        size: reported ?? bytes.length,
        arrayBuffer: async () => bytes.slice().buffer,
        text: async () => Buffer.from(bytes).toString(),
        extension: () => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''),
        reportingSize: (kilobytes: number) => file(name, type, bytes, kilobytes * 1024),
    };
}

/**
 * create()'s bytes: zeros, except that a type the file checks sniff from content starts with
 * its magic bytes, the way PHP's fake reports the mime type it was given (an .ico header for
 * image/x-icon).
 */
function fakeContent(mimeType: string, length: number): Uint8Array {
    const bytes = new Uint8Array(length);
    if ((mimeType === 'image/x-icon' || mimeType === 'image/vnd.microsoft.icon') && length >= 8) {
        bytes.set([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10]);
    }
    return bytes;
}

export const UploadedFile = {
    fake() {
        return {
            /** UploadedFile::fake()->image($name, $width = 10, $height = 10): a real PNG (its bytes are PNG whatever the name). */
            image: (name: string, width = 10, height = 10): FakeUpload => file(name, 'image/png', pngBytes(width, height)),
            /** UploadedFile::fake()->create($name, $kilobytes, $mimeType). */
            create: (name: string, kilobytes = 0, mimeType = 'application/octet-stream'): FakeUpload => file(name, mimeType, fakeContent(mimeType, kilobytes * 1024)),
            /** UploadedFile::fake()->createWithContent($name, $content). */
            createWithContent: (name: string, content: string, mimeType = 'application/octet-stream'): FakeUpload => file(name, mimeType, new Uint8Array(Buffer.from(content))),
        };
    },
};
