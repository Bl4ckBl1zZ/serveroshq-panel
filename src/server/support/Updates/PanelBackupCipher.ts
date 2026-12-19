import { createHash } from 'node:crypto';
import sodium from 'libsodium-wrappers';

const magic = Buffer.from('SOSB\x01');
const prefix = 'serveros-backup-key-1-';
const chunk = 65536;
const id = (key: Uint8Array) => createHash('sha256').update(key).digest().subarray(0, 8);

function publicBytes(value: string) {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length !== 32 || bytes.toString('base64') !== value) throw new Error('The backups’ public key is damaged. Make a new recovery key.');
    return bytes;
}

function secretBytes(key: string) {
    const text = key.trim();
    const encoded = text.startsWith(prefix) ? text.slice(prefix.length) : '';
    const bytes = Buffer.from(encoded, 'base64url');
    if (bytes.length !== 32 || bytes.toString('base64url') !== encoded) throw new Error(`That isn’t a recovery key. It starts with ${prefix}`);
    return bytes;
}

// Keep one frame until EOF so even an exact multiple of 64 KiB gets the final tag.
async function* frames(input: AsyncIterable<Uint8Array>, size: number, first = size) {
    let frame = Buffer.allocUnsafe(first);
    let used = 0;
    for await (const piece of input) {
        for (let at = 0; at < piece.length;) {
            if (used === frame.length) {
                yield frame;
                frame = Buffer.allocUnsafe(size);
                used = 0;
            }
            const n = Math.min(frame.length - used, piece.length - at);
            frame.set(piece.subarray(at, at + n), used);
            at += n;
            used += n;
        }
    }
    yield frame.subarray(0, used);
}

export const PanelBackupCipher = {
    async makeKey() {
        await sodium.ready;
        const pair = sodium.crypto_box_keypair();
        try {
            return { key: prefix + sodium.to_base64(pair.privateKey, sodium.base64_variants.URLSAFE_NO_PADDING), public: Buffer.from(pair.publicKey).toString('base64') };
        } finally {
            sodium.memzero(pair.privateKey);
        }
    },

    fingerprint(value: string) {
        return id(publicBytes(value)).toString('hex').match(/.{4}/g)!.join(' ');
    },

    async publicKeyOf(key: string) {
        await sodium.ready;
        const secret = secretBytes(key);
        try {
            return Buffer.from(sodium.crypto_scalarmult_base(secret)).toString('base64');
        } finally {
            sodium.memzero(secret);
        }
    },

    async *encrypt(input: AsyncIterable<Uint8Array>, value: string) {
        await sodium.ready;
        const pk = publicBytes(value);
        const ad = Buffer.concat([magic, id(pk)]);
        const key = sodium.crypto_secretstream_xchacha20poly1305_keygen();
        const { state, header } = sodium.crypto_secretstream_xchacha20poly1305_init_push(key);
        const sealed = sodium.crypto_box_seal(key, pk);
        sodium.memzero(key);
        yield Buffer.concat([ad, sealed, header]);
        let previous;
        for await (const frame of frames(input, chunk)) {
            if (previous) yield sodium.crypto_secretstream_xchacha20poly1305_push(state, previous, ad, sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE);
            previous = frame;
        }
        yield sodium.crypto_secretstream_xchacha20poly1305_push(state, previous!, ad, sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL);
    },

    async *decrypt(input: AsyncIterable<Uint8Array>, recovery: string) {
        await sodium.ready;
        // SOSB v1 has a 13-byte authenticated prefix, an 80-byte sealed key and a 24-byte stream header.
        const stream = frames(input, chunk + sodium.crypto_secretstream_xchacha20poly1305_ABYTES, 117);
        const head = (await stream.next()).value;
        if (!head || head.length !== 117 || !head.subarray(0, 5).equals(magic)) throw new Error('This isn’t an encrypted ServerOS backup.');
        const secret = secretBytes(recovery);
        const ad = head.subarray(0, 13);
        let state;
        try {
            const pk = sodium.crypto_scalarmult_base(secret);
            if (!id(pk).equals(ad.subarray(5))) throw new Error('This backup was locked with another recovery key.');
            const key = sodium.crypto_box_seal_open(head.subarray(13, 93), pk, secret);
            state = sodium.crypto_secretstream_xchacha20poly1305_init_pull(head.subarray(93), key);
            sodium.memzero(key);
        } finally {
            sodium.memzero(secret);
        }
        let done = false;
        for await (const frame of stream) {
            if (done) throw new Error('The backup has more after its end.');
            const opened = sodium.crypto_secretstream_xchacha20poly1305_pull(state, frame, ad);
            if (!opened) throw new Error('The backup is damaged, or was changed after it was made.');
            done = opened.tag === sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL;
            yield opened.message;
        }
        if (!done) throw new Error('The backup ends early. It’s incomplete.');
    },
};
