/**
 * What the file rules (file, image, mimes, mimetypes, extensions, dimensions,
 * size/min/max on files) need from an upload, read once from its bytes:
 *
 *   - mimeType: detected from content like PHP's finfo (Symfony getMimeType()),
 *     for the formats an upload realistically is (images, PDF, archives, text);
 *   - extension: Symfony's guessExtension() for that MIME type;
 *   - dimensions: width/height for PNG, GIF, JPEG, WebP and BMP (getimagesize);
 *   - clientExtension: getClientOriginalExtension() from the client file name.
 */
import type { FileLike } from './support';

export interface FileInfo {
    size: number;
    mimeType: string;
    extension: string | null;
    clientExtension: string;
    dimensions: [number, number] | null;
}

const EXTENSIONS: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/pjpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/x-ms-bmp': 'bmp',
    'image/x-bmp': 'bmp',
    'image/svg+xml': 'svg',
    'image/svg': 'svg',
    'image/vnd.microsoft.icon': 'ico',
    'image/x-icon': 'ico',
    'image/avif': 'avif',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/tiff': 'tif',
    'application/pdf': 'pdf',
    'application/zip': 'zip',
    'application/gzip': 'gz',
    'application/x-gzip': 'gz',
    'application/x-tar': 'tar',
    'application/json': 'json',
    'text/plain': 'txt',
    'text/html': 'html',
    'text/xml': 'xml',
    'application/xml': 'xml',
    'text/csv': 'csv',
    'text/x-php': 'php',
    'application/x-php': 'php',
    'application/octet-stream': 'bin',
};

function startsWith(b: Uint8Array, sig: number[], offset = 0): boolean {
    if (b.length < offset + sig.length) return false;
    return sig.every((v, i) => b[offset + i] === v);
}

function ascii(b: Uint8Array, from: number, to: number): string {
    return Buffer.from(b.subarray(from, Math.min(to, b.length))).toString('latin1');
}

/** Content sniffing in the spirit of libmagic for the formats uploads use. */
export function detectMimeType(b: Uint8Array): string {
    if (b.length === 0) return 'application/x-empty';
    if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
    if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
    if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return 'image/gif';
    if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
    if (ascii(b, 0, 2) === 'BM' && b.length >= 26) return 'image/bmp';
    if (startsWith(b, [0x00, 0x00, 0x01, 0x00]) && b.length >= 6) return 'image/vnd.microsoft.icon';
    if (ascii(b, 4, 8) === 'ftyp') {
        const brand = ascii(b, 8, 12);
        if (brand === 'avif' || brand === 'avis') return 'image/avif';
        if (['heic', 'heix', 'heim', 'heis'].includes(brand)) return 'image/heic';
        if (brand === 'mif1' || brand === 'msf1') return 'image/heif';
    }
    if (startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2a])) return 'image/tiff';
    if (ascii(b, 0, 5) === '%PDF-') return 'application/pdf';
    if (startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06])) return 'application/zip';
    if (startsWith(b, [0x1f, 0x8b])) return 'application/gzip';
    if (b.length > 262 && ascii(b, 257, 262) === 'ustar') return 'application/x-tar';

    // Text formats.
    const head = Buffer.from(b.subarray(0, Math.min(b.length, 8192)));
    const isText = !head.includes(0) && isProbablyText(head);
    if (!isText) return 'application/octet-stream';
    const text = head.toString('utf8').replace(/^\ufeff/, '');
    const trimmed = text.trimStart();
    if (/^<svg[\s>]/i.test(trimmed) || (/^<\?xml/i.test(trimmed) && /<svg[\s>]/i.test(text))) return 'image/svg+xml';
    if (/^<\?php/i.test(trimmed)) return 'text/x-php';
    if (/^<!doctype html|^<html[\s>]/i.test(trimmed)) return 'text/html';
    if (/^<\?xml/i.test(trimmed)) return 'text/xml';
    if (/^[{[]/.test(trimmed)) {
        try {
            JSON.parse(Buffer.from(b).toString('utf8'));
            return 'application/json';
        } catch {
            /* plain text */
        }
    }
    return 'text/plain';
}

function isProbablyText(buf: Buffer): boolean {
    for (const byte of buf) {
        if (byte < 0x09 || (byte > 0x0d && byte < 0x20 && byte !== 0x1b)) return false;
    }
    return true;
}

function readDimensions(b: Uint8Array, mime: string): [number, number] | null {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    try {
        if (mime === 'image/png' && b.length >= 24) return [dv.getUint32(16), dv.getUint32(20)];
        if (mime === 'image/gif' && b.length >= 10) return [dv.getUint16(6, true), dv.getUint16(8, true)];
        if (mime === 'image/bmp' && b.length >= 26) return [Math.abs(dv.getInt32(18, true)), Math.abs(dv.getInt32(22, true))];
        if (mime === 'image/webp' && b.length >= 30) {
            const chunk = ascii(b, 12, 16);
            if (chunk === 'VP8 ') return [dv.getUint16(26, true) & 0x3fff, dv.getUint16(28, true) & 0x3fff];
            if (chunk === 'VP8L') {
                const bits = dv.getUint32(21, true);
                return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
            }
            if (chunk === 'VP8X') {
                const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
                const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
                return [w, h];
            }
            return null;
        }
        if (mime === 'image/jpeg') {
            let i = 2;
            while (i + 9 < b.length) {
                if (b[i] !== 0xff) {
                    i++;
                    continue;
                }
                const marker = b[i + 1];
                if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
                    i += 2;
                    continue;
                }
                const len = dv.getUint16(i + 2);
                if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                    return [dv.getUint16(i + 7), dv.getUint16(i + 5)];
                }
                i += 2 + len;
            }
            return null;
        }
        if (mime === 'image/vnd.microsoft.icon' && b.length >= 8) return [b[6] || 256, b[7] || 256];
    } catch {
        return null;
    }
    return null;
}

/** Reads what the validator needs to know about an upload. */
export async function inspectFile(file: FileLike): Promise<FileInfo> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mimeType = detectMimeType(bytes);
    const dot = file.name.lastIndexOf('.');
    return {
        size: file.size,
        mimeType,
        extension: EXTENSIONS[mimeType] ?? null,
        clientExtension: dot === -1 ? '' : file.name.slice(dot + 1),
        dimensions: readDimensions(bytes, mimeType),
    };
}
