/**
 * The few lines of ZipArchive the support bundle uses (addFromString, close): a zip of
 * deflated entries, written in one go. Readable by any unzip.
 */
import zlib from 'node:zlib';

interface Entry {
    name: Buffer;
    data: Buffer;
    compressed: Buffer;
    crc: number;
    offset: number;
}

/** DOS date and time, as zip headers keep them. */
function dosTime(at: Date): { time: number; date: number } {
    return {
        time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
        date: (Math.max(0, at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
    };
}

export class ZipWriter {
    private readonly entries: Entry[] = [];

    constructor(private readonly at: Date = new Date()) {}

    addFromString(name: string, contents: string | Buffer): this {
        const data = Buffer.isBuffer(contents) ? contents : Buffer.from(contents, 'utf8');
        this.entries.push({ name: Buffer.from(name, 'utf8'), data, compressed: zlib.deflateRawSync(data), crc: zlib.crc32(data) >>> 0, offset: 0 });

        return this;
    }

    toBuffer(): Buffer {
        const { time, date } = dosTime(this.at);
        const parts: Buffer[] = [];
        let offset = 0;

        for (const entry of this.entries) {
            entry.offset = offset;
            const header = Buffer.alloc(30);
            header.writeUInt32LE(0x04034b50, 0);
            header.writeUInt16LE(20, 4); // version needed
            header.writeUInt16LE(0x0800, 6); // UTF-8 names
            header.writeUInt16LE(8, 8); // deflate
            header.writeUInt16LE(time, 10);
            header.writeUInt16LE(date, 12);
            header.writeUInt32LE(entry.crc, 14);
            header.writeUInt32LE(entry.compressed.length, 18);
            header.writeUInt32LE(entry.data.length, 22);
            header.writeUInt16LE(entry.name.length, 26);
            header.writeUInt16LE(0, 28);
            parts.push(header, entry.name, entry.compressed);
            offset += header.length + entry.name.length + entry.compressed.length;
        }

        const directoryStart = offset;
        for (const entry of this.entries) {
            const header = Buffer.alloc(46);
            header.writeUInt32LE(0x02014b50, 0);
            header.writeUInt16LE(0x031e, 4); // made by: Unix, 3.0
            header.writeUInt16LE(20, 6);
            header.writeUInt16LE(0x0800, 8);
            header.writeUInt16LE(8, 10);
            header.writeUInt16LE(time, 12);
            header.writeUInt16LE(date, 14);
            header.writeUInt32LE(entry.crc, 16);
            header.writeUInt32LE(entry.compressed.length, 20);
            header.writeUInt32LE(entry.data.length, 24);
            header.writeUInt16LE(entry.name.length, 28);
            header.writeUInt16LE(0, 30); // extra
            header.writeUInt16LE(0, 32); // comment
            header.writeUInt16LE(0, 34); // disk
            header.writeUInt16LE(0, 36); // internal attributes
            header.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external: a regular file, rw-r--r--
            header.writeUInt32LE(entry.offset, 42);
            parts.push(header, entry.name);
            offset += header.length + entry.name.length;
        }

        const end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0);
        end.writeUInt16LE(this.entries.length, 8);
        end.writeUInt16LE(this.entries.length, 10);
        end.writeUInt32LE(offset - directoryStart, 12);
        end.writeUInt32LE(directoryStart, 16);
        parts.push(end);

        return Buffer.concat(parts);
    }
}
