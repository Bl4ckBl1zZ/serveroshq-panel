/**
 * App\Support\Integrations\Aws\AwsPrices: on-demand Linux prices of EC2 instance types,
 * from the Price List Query API (GetProducts), filtered down to the types asked for in
 * one region. Prices are public and the same for every account, so they're cached by
 * region for a day. Without pricing:GetProducts there are simply no prices.
 *
 *   await AwsPrices.in(client, 'eu-west-2', ['t3.micro'])   // { 't3.micro': { monthly: 8.32, hourly: 0.0114 } }
 */
import { createHash } from 'node:crypto';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { floatval } from '@/server/laravel/php';
import { dig, isArrayValue, isNumeric, phpRound, type Row, values } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import type { ServerPrice } from '../Servers/ServerType';
import type { AwsClient } from './AwsClient';

const VALUE_LIMIT = 1000;

const MAX_PAGES = 10;

export class AwsPrices {
    static readonly HOURS_A_MONTH = 730;

    static async in(client: AwsClient, region: string, types: string[]): Promise<Record<string, ServerPrice>> {
        if (types.length === 0) return {};
        types = [...types].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const key = 'integrations:aws:prices:' + region + ':' + createHash('md5').update(types.join(',')).digest('hex');
        const cached = await Cache.get<Record<string, ServerPrice> | null>(key);
        if (cached !== null && typeof cached === 'object') return cached;

        let prices: Record<string, ServerPrice>;
        try {
            prices = await AwsPrices.fetch(client, region, types);
        } catch (e) {
            if (e instanceof IntegrationFailed) return {};
            throw e;
        }
        await Cache.put(key, prices, now().addDay());

        return prices;
    }

    private static async fetch(client: AwsClient, region: string, types: string[]): Promise<Record<string, ServerPrice>> {
        const prices: Record<string, ServerPrice> = {};
        for (const chunk of AwsPrices.chunks(types)) {
            let token: string | null = null;
            for (let page = 0; page < MAX_PAGES; page++) {
                const request: Row = {
                    ServiceCode: 'AmazonEC2',
                    FormatVersion: 'aws_v1',
                    MaxResults: 100,
                    NextToken: token,
                    Filters: [
                        { Type: 'TERM_MATCH', Field: 'regionCode', Value: region },
                        { Type: 'TERM_MATCH', Field: 'operatingSystem', Value: 'Linux' },
                        { Type: 'TERM_MATCH', Field: 'operation', Value: 'RunInstances' },
                        { Type: 'TERM_MATCH', Field: 'tenancy', Value: 'Shared' },
                        { Type: 'TERM_MATCH', Field: 'preInstalledSw', Value: 'NA' },
                        { Type: 'TERM_MATCH', Field: 'capacitystatus', Value: 'Used' },
                        { Type: 'ANY_OF', Field: 'instanceType', Value: chunk.join(',') },
                    ],
                };
                const body = await client.pricing('GetProducts', Object.fromEntries(Object.entries(request).filter(([, value]) => value !== null)));
                for (const item of values(body.PriceList ?? [])) {
                    const product = typeof item === 'string' ? safeJson(item) : item;
                    const found = isArrayValue(product) ? AwsPrices.hourly(product) : null;
                    if (found !== null && types.includes(found[0]) && prices[found[0]] === undefined) {
                        prices[found[0]] = { monthly: phpRound(found[1] * AwsPrices.HOURS_A_MONTH, 2), hourly: found[1] };
                    }
                }
                const next = body.NextToken ?? null;
                if (typeof next !== 'string' || next === '' || next === token) break;
                token = next;
            }
        }

        return prices;
    }

    /** The type and its on-demand price an hour in USD, from one price list item. */
    private static hourly(product: Row): [string, number] | null {
        const type = dig(product, 'product', 'attributes', 'instanceType');
        if (typeof type !== 'string') return null;
        for (const term of values(dig(product, 'terms', 'OnDemand'))) {
            for (const dimension of values(dig(term, 'priceDimensions'))) {
                const usd = dig(dimension, 'pricePerUnit', 'USD');
                if (dig(dimension, 'unit') === 'Hrs' && isNumeric(usd) && floatval(usd) > 0) return [type, floatval(usd)];
            }
        }

        return null;
    }

    /** Type names in comma-joined runs that fit in one filter value. */
    private static chunks(types: string[]): string[][] {
        const chunks: string[][] = [];
        let current: string[] = [];
        for (const type of types) {
            if (current.length > 0 && Buffer.byteLength([...current, type].join(','), 'utf8') > VALUE_LIMIT) {
                chunks.push(current);
                current = [];
            }
            current.push(type);
        }
        if (current.length > 0) chunks.push(current);

        return chunks;
    }
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}
