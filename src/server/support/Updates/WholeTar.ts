// Check headers at block boundaries so a zero-filled database dump cannot fake the end of a tar.
export async function* wholeTar(input: AsyncIterable<Uint8Array>) {
    const header = Buffer.alloc(512);
    let used = 0;
    let skip = 0;
    let empty = 0;
    let files = 0;
    const invalid = () => new Error('The backup from the server is incomplete or damaged, so it wasn’t sent.');
    for await (const piece of input) {
        for (let at = 0; at < piece.length;) {
            if (skip) {
                const n = Math.min(skip, piece.length - at);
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
            skip = Math.ceil(size / 512) * 512;
            if (!Number.isSafeInteger(skip)) throw invalid();
            files++;
        }
        yield piece;
    }
    if (!files || empty !== 2) throw invalid();
}
