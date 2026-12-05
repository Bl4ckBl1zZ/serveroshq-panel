/**
 * PHP's filter_var(FILTER_VALIDATE_IP, flags) (PHP 8.4) and Symfony's IpUtils::checkIp /
 * PRIVATE_SUBNETS, for code that decides whether an address is public or private
 * (DaemonFacts, HostResolver). Checked against PHP in tests/fixtures/platform/filter_ip.json.
 *
 *   filterIp('10.0.0.5', { v4: true, noPriv: true })   // false
 *   checkIp('100.64.0.1', ['100.64.0.0/10'])            // true
 */

/** PHP's IPv4 syntax: four decimal parts 0-255, no leading zeros. */
export function parseIpv4(ip: string): number[] | null {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    const out: number[] = [];
    for (const part of parts) {
        if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
        const n = Number(part);
        if (n > 255) return null;
        out.push(n);
    }
    return out;
}

/** An IPv6 address as eight 16-bit groups (an embedded IPv4 tail allowed), or null. */
export function parseIpv6(ip: string): number[] | null {
    if (ip === '' || !ip.includes(':') || /[^0-9a-fA-F:.]/.test(ip)) return null;
    let text = ip;
    let tail: number[] = [];
    if (text.includes('.')) {
        const at = text.lastIndexOf(':');
        const v4 = parseIpv4(text.slice(at + 1));
        if (v4 === null) return null;
        tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
        const prefix = text.slice(0, at + 1);
        text = prefix.endsWith('::') ? prefix : prefix.slice(0, -1);
    }
    const halves = text.split('::');
    if (halves.length > 2) return null;
    const group = (s: string): number[] | null => {
        if (s === '') return [];
        const out: number[] = [];
        for (const g of s.split(':')) {
            if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
            out.push(parseInt(g, 16));
        }
        return out;
    };
    const head = group(halves[0]);
    const rest = halves.length === 2 ? group(halves[1]) : [];
    if (head === null || rest === null) return null;
    const want = 8 - tail.length;
    if (halves.length === 1) {
        if (head.length !== want) return null;
        return [...head, ...tail];
    }
    if (head.length + rest.length >= want) return null;
    return [...head, ...new Array<number>(want - head.length - rest.length).fill(0), ...rest, ...tail];
}

export interface IpFlags {
    v4?: boolean;
    v6?: boolean;
    noPriv?: boolean;
    noRes?: boolean;
}

/** filter_var($ip, FILTER_VALIDATE_IP, flags) !== false. */
export function filterIp(ip: string, flags: IpFlags = {}): boolean {
    const anyFamily = !flags.v4 && !flags.v6;
    const v4 = parseIpv4(ip);
    if (v4 !== null) {
        if (!anyFamily && !flags.v4) return false;
        if (flags.noPriv && (v4[0] === 10 || (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) || (v4[0] === 192 && v4[1] === 168))) return false;
        if (flags.noRes && (v4[0] === 0 || v4[0] >= 240 || v4[0] === 127 || (v4[0] === 169 && v4[1] === 254))) return false;
        return true;
    }
    const v6 = parseIpv6(ip);
    if (v6 === null) return false;
    if (!anyFamily && !flags.v6) return false;
    if (flags.noPriv && v6[0] >= 0xfc00 && v6[0] <= 0xfdff) return false;
    if (flags.noRes) {
        const zeroUpTo = (n: number) => v6.slice(0, n).every((g) => g === 0);
        if (zeroUpTo(7) && (v6[7] === 0 || v6[7] === 1)) return false;
        if (v6[0] >= 0xfe80 && v6[0] <= 0xfebf) return false;
        if (zeroUpTo(5) && v6[5] === 0xffff) return false;
    }
    return true;
}

function bytes(groups: number[]): number[] {
    return groups.flatMap((g) => [g >> 8, g & 0xff]);
}

function inSubnet(ip: number[], net: number[], bits: number): boolean {
    for (let i = 0; i < ip.length * 8 && i < bits; i++) {
        const byte = i >> 3;
        const mask = 0x80 >> (i & 7);
        if ((ip[byte] & mask) !== (net[byte] & mask)) return false;
    }
    return true;
}

/** Symfony IpUtils::checkIp: whether the address is in any of the ranges (same family only). */
export function checkIp(ip: string, ranges: readonly string[]): boolean {
    const isV6 = (ip.match(/:/g) ?? []).length > 1;
    for (const range of ranges) {
        const [address, maskText] = range.split('/', 2);
        if (isV6) {
            const want = parseIpv6(ip);
            const net = parseIpv6(address);
            if (want === null || net === null) continue;
            if (maskText !== undefined && !/^\d+$/.test(maskText)) continue;
            const bits = maskText === undefined ? 128 : Number(maskText);
            if (!Number.isInteger(bits) || bits < 0 || bits > 128) continue;
            if (inSubnet(bytes(want), bytes(net), bits)) return true;
        } else {
            const want = parseIpv4(ip);
            const net = parseIpv4(address);
            if (want === null || net === null) continue;
            if (maskText !== undefined && !/^\d+$/.test(maskText)) continue;
            const bits = maskText === undefined ? 32 : Number(maskText);
            if (!Number.isInteger(bits) || bits < 0 || bits > 32) continue;
            if (inSubnet(want, net, bits)) return true;
        }
    }
    return false;
}

/** Symfony IpUtils::PRIVATE_SUBNETS. */
export const PRIVATE_SUBNETS: readonly string[] = [
    '127.0.0.0/8',
    '10.0.0.0/8',
    '192.168.0.0/16',
    '192.0.0.0/24',
    '192.0.2.0/24',
    '198.51.100.0/24',
    '203.0.113.0/24',
    '172.16.0.0/12',
    '169.254.0.0/16',
    '192.88.99.0/24',
    '198.18.0.0/15',
    '0.0.0.0/8',
    '240.0.0.0/4',
    '100.64.0.0/10',
    '224.0.0.0/4',
    '::1/128',
    'fc00::/7',
    'fe80::/10',
    'fec0::/10',
    '::ffff:0:0/96',
    '::/128',
    '::/96',
    '100::/64',
    '2002::/16',
    '2001::/32',
    '2001:db8::/32',
    '2001:0002::/48',
    '64:ff9b::/96',
    '64:ff9b:1::/48',
    'ff00::/8',
];
