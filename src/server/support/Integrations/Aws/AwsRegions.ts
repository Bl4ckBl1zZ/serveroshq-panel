/**
 * App\Support\Integrations\Aws\AwsRegions: the places AWS's commercial regions are in.
 * DescribeRegions only gives codes, so the city and country come from here; a code
 * that isn't here yet shows as itself.
 *
 *   AwsRegions.label('eu-west-2')   // 'London (eu-west-2)'
 */
import { ServerLocation } from '../Servers/ServerLocation';

const PLACES: Record<string, [string, string]> = {
    'us-east-1': ['N. Virginia', 'US'],
    'us-east-2': ['Ohio', 'US'],
    'us-west-1': ['N. California', 'US'],
    'us-west-2': ['Oregon', 'US'],
    'ca-central-1': ['Montreal', 'CA'],
    'ca-west-1': ['Calgary', 'CA'],
    'mx-central-1': ['Querétaro', 'MX'],
    'sa-east-1': ['São Paulo', 'BR'],
    'eu-west-1': ['Ireland', 'IE'],
    'eu-west-2': ['London', 'GB'],
    'eu-west-3': ['Paris', 'FR'],
    'eu-central-1': ['Frankfurt', 'DE'],
    'eu-central-2': ['Zurich', 'CH'],
    'eu-north-1': ['Stockholm', 'SE'],
    'eu-south-1': ['Milan', 'IT'],
    'eu-south-2': ['Spain', 'ES'],
    'il-central-1': ['Tel Aviv', 'IL'],
    'me-south-1': ['Bahrain', 'BH'],
    'me-central-1': ['UAE', 'AE'],
    'af-south-1': ['Cape Town', 'ZA'],
    'ap-south-1': ['Mumbai', 'IN'],
    'ap-south-2': ['Hyderabad', 'IN'],
    'ap-east-1': ['Hong Kong', 'HK'],
    'ap-east-2': ['Taipei', 'TW'],
    'ap-northeast-1': ['Tokyo', 'JP'],
    'ap-northeast-2': ['Seoul', 'KR'],
    'ap-northeast-3': ['Osaka', 'JP'],
    'ap-southeast-1': ['Singapore', 'SG'],
    'ap-southeast-2': ['Sydney', 'AU'],
    'ap-southeast-3': ['Jakarta', 'ID'],
    'ap-southeast-4': ['Melbourne', 'AU'],
    'ap-southeast-5': ['Malaysia', 'MY'],
    'ap-southeast-7': ['Thailand', 'TH'],
};

const ZONES: Record<string, string> = {
    us: 'North America',
    ca: 'North America',
    mx: 'North America',
    sa: 'South America',
    eu: 'Europe',
    il: 'Middle East',
    me: 'Middle East',
    af: 'Africa',
    ap: 'Asia Pacific',
};

export class AwsRegions {
    static valid(code: string): boolean {
        return /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(code);
    }

    static codes(): string[] {
        return Object.keys(PLACES);
    }

    static location(code: string): ServerLocation {
        const [city, country] = PLACES[code] ?? [code, ''];

        return new ServerLocation(code, city, country, ZONES[code.slice(0, 2)] ?? null);
    }

    static label(code: string): string {
        return PLACES[code] !== undefined ? PLACES[code][0] + ' (' + code + ')' : code;
    }

    static options(): { value: string; label: string }[] {
        return AwsRegions.codes().map((code) => ({ value: code, label: AwsRegions.label(code) }));
    }

    /** Known regions in this list's order, then any others by code. */
    static sort(codes: string[]): string[] {
        const order = new Map(AwsRegions.codes().map((code, i) => [code, i]));
        const rank = (code: string) => order.get(code) ?? Number.MAX_SAFE_INTEGER;
        const sorted = [...codes].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));

        return [...new Set(sorted)];
    }
}
