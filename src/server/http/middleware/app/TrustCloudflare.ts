/**
 * App\Http\Middleware\TrustCloudflare: behind Cloudflare (edge address in its
 * ranges) or its tunnel (config('serveros.tunnel') === 'cloudflare' and a private
 * sender), the visitor's address comes from CF-Connecting-IP, HTTPS from
 * X-Forwarded-Proto (tunnel only), and the country from CF-IPCountry
 * (request attribute 'cloudflare.country').
 */
import { isIP } from 'node:net';
import { config } from '@/server/laravel/config';
import { ipInRanges } from '../framework/globals';
import type { Middleware } from '../../types';

export const CLOUDFLARE_RANGES = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
    '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
    '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
    '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
    '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];
export const TUNNEL_RANGES = ['127.0.0.0/8', '::1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'];
export const COUNTRY = 'cloudflare.country';

function throughTunnel(from: string): boolean {
    return config('serveros.tunnel') === 'cloudflare' && from !== '' && ipInRanges(from, TUNNEL_RANGES);
}

export const trustCloudflare: Middleware = (req, next) => {
    const edge = req.ip();
    const visitor = (req.header('cf-connecting-ip') ?? '').trim();
    const tunnel = throughTunnel(edge);
    if (visitor !== '' && isIP(visitor) && (tunnel || ipInRanges(edge, CLOUDFLARE_RANGES))) {
        req.setIp(visitor);
        if (tunnel && (req.header('x-forwarded-proto') ?? '').toLowerCase() === 'https') req.url.protocol = 'https:';
        req.headers.delete('x-forwarded-for');
        const country = (req.header('cf-ipcountry') ?? '').trim().toUpperCase();
        if (/^[A-Z][A-Z0-9]$/.test(country) && country !== 'XX') req.attributes.set(COUNTRY, country);
    }
    return next(req);
};
