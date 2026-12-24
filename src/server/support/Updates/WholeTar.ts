// Pax records are a few lines; more than this isn't a backup's tar.
const MAX_RECORDS = 1024 * 1024;

/**
 * The size a pax header's records ("<length> <key>=<value>\n" each) give the file after it,
 * `size` when they give none, or false when they can't be read.
 */
function paxSize(records: string, size: number | null): number | null | false {
    const record = /([1-9]\d{0,6}) ([^=\n]+)=/y;
    for (let at = 0; at < records.length;) {
        record.lastIndex = at;
        const m = record.exec(records);
        // Each record ends on the newline its length points to.
        const end = m === null ? 0 : at + Number(m[1]) - 1;
        if (m === null || records[end] !== '\n') return false;
        if (m[2] === 'size') {
            const value = records.slice(at + m[0].length, end);
            // An empty value takes back a size given before.
            if (value !== '' && !/^\d{1,19}$/.test(value)) return false;
            size = value === '' ? null : Number(value);
        }
        at = end + 1;
    }

    return size;
}

/**
 * Checks headers at block boundaries, so a zero-filled database dump cannot fake the end of a
 * tar. A size too big for the header comes in base-256 (GNU tar) or in a pax header before the
 * file (pax, as bsdtar and GNU tar --format=posix write it), so both are read. GNU long names
 * and pax headers aren't files.
 */
export async function* wholeTar(input: AsyncIterable<Uint8Array>) {
    const header = Buffer.alloc(512);
    let used = 0;
    let skip = 0;
    let empty = 0;
    let files = 0;
    // A pax header's records as they arrive, without the padding.
    let records: Buffer | null = null;
    let recorded = 0;
    // The next file's size from a pax header, in place of its own header's.
    let nextSize: number | null = null;
    // A long name or pax header came, and the file it's for hasn't yet.
    let waiting = false;
    const invalid = () => new Error('The backup from the server is incomplete or damaged, so it wasn’t sent.');
    for await (const piece of input) {
        for (let at = 0; at < piece.length;) {
            if (skip) {
                const n = Math.min(skip, piece.length - at);
                if (records !== null) {
                    // Only the records, never the padding or a file after them.
                    const part = piece.subarray(at, at + Math.min(n, records.length - recorded));
                    records.set(part, recorded);
                    recorded += part.length;
                    if (recorded === records.length) {
                        const read = paxSize(records.toString('latin1'), nextSize);
                        if (read === false) throw invalid();
                        nextSize = read;
                        records = null;
                    }
                }
                at += n;
                skip -= n;
                continue;
            }
            if (empty === 2) {
                if (piece.subarray(at).some(Boolean)) throw invalid();
                break;
            }
            const n = Math.min(512 - used, piece.length - at);
            header.set(piece.subarray(at, at + n), used);
            at += n;
            used += n;
            if (used < 512) continue;
            used = 0;
            if (!header.some(Boolean)) {
                // The end came before the file a long name or pax header was for.
                if (waiting) throw invalid();
                empty++;
                continue;
            }
            const octal = (start: number, end: number) => header.toString('latin1', start, end).replace(/^[\0 ]+|[\0 ]+$/g, '');
            const checksum = octal(148, 156);
            header.fill(32, 148, 156);
            if (empty || !/^[0-7]{1,7}$/.test(checksum) || parseInt(checksum, 8) !== header.reduce((sum, byte) => sum + byte, 0)) throw invalid();
            let size = 0;
            if (header[124] & 128) {
                size = header[124] & 127;
                for (const byte of header.subarray(125, 136)) size = size * 256 + byte;
            } else {
                const digits = octal(124, 136) || '0';
                if (!/^[0-7]{1,11}$/.test(digits)) throw invalid();
                size = parseInt(digits, 8);
            }
            const type = String.fromCharCode(header[156]);
            if (type === 'L' || type === 'K' || type === 'x') {
                // GNU long name or link, or a pax header: about the file after it.
                waiting = true;
                if (type === 'x' && size > 0) {
                    if (size > MAX_RECORDS) throw invalid();
                    records = Buffer.alloc(size);
                    recorded = 0;
                }
            } else if (type !== 'g') {
                // A pax global header isn't a file either. A size in one is ignored on
                // purpose: no tar writes one, and at worst the tar then isn't whole.
                size = nextSize ?? size;
                nextSize = null;
                waiting = false;
                files++;
            }
            skip = Math.ceil(size / 512) * 512;
            // Too big to count exactly: turned down, never rounded.
            if (!Number.isSafeInteger(size) || !Number.isSafeInteger(skip)) throw invalid();
        }
        yield piece;
    }
    if (!files || empty !== 2) throw invalid();
}
