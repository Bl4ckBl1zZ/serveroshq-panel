/**
 * The logos an external service can wear: the panel's own brand marks plus the providers people
 * use outside their machines. Kept apart from brandLogos so a machine service's logo never
 * changes because of these.
 */
import {
    siAlgolia,
    siApachekafka,
    siAuth0,
    siBunnydotnet,
    siClerk,
    siElasticsearch,
    siFastly,
    siFirebase,
    siGooglecloud,
    siMailgun,
    siMysql,
    siNeon,
    siNetlify,
    siPlanetscale,
    siRabbitmq,
    siResend,
    siStripe,
    siSupabase,
    siTurso,
    siUpstash,
    siVercel,
} from "simple-icons";
import type { SimpleIcon } from "simple-icons";
import { brandLogos, brandMark, type BrandMark } from "@/ui/lib/brandLogos";

const MONO_DARK = "#ededed";
const MONO_LIGHT = "#151515";

function mark(icon: SimpleIcon, mono = false): BrandMark {
    const brand = `#${icon.hex}`;

    return {
        kind: "path",
        title: icon.title,
        path: icon.path,
        dark: mono ? MONO_DARK : brand,
        light: mono ? MONO_LIGHT : brand,
    };
}

const extra: Record<string, BrandMark> = {
    planetscale: mark(siPlanetscale, true),
    supabase: mark(siSupabase),
    neon: mark(siNeon),
    upstash: mark(siUpstash),
    turso: mark(siTurso),
    mysql: mark(siMysql),
    firebase: mark(siFirebase),
    googlecloud: mark(siGooglecloud),
    elasticsearch: mark(siElasticsearch),
    algolia: mark(siAlgolia),
    rabbitmq: mark(siRabbitmq),
    kafka: mark(siApachekafka, true),
    resend: mark(siResend, true),
    mailgun: mark(siMailgun),
    stripe: mark(siStripe),
    auth0: mark(siAuth0, true),
    clerk: mark(siClerk),
    vercel: mark(siVercel, true),
    netlify: mark(siNetlify),
    fastly: mark(siFastly),
    bunny: mark(siBunnydotnet),
};

/** What the logo picker offers, in this order. */
export const EXTERNAL_LOGOS: string[] = [
    "cloudflare",
    "aws",
    "googlecloud",
    "digitalocean",
    "hetzner",
    "planetscale",
    "supabase",
    "neon",
    "turso",
    "postgres",
    "mysql",
    "mariadb",
    "mongodb",
    "redis",
    "upstash",
    "clickhouse",
    "elasticsearch",
    "meili",
    "algolia",
    "firebase",
    "rabbitmq",
    "kafka",
    "minio",
    "backblaze",
    "resend",
    "mailgun",
    "stripe",
    "auth0",
    "clerk",
    "vercel",
    "netlify",
    "fastly",
    "bunny",
    "sentry",
    "github",
    "gitlab",
    "slack",
    "openai",
    "anthropic",
];

export function externalMark(
    name: string | null | undefined,
): BrandMark | null {
    if (!name) return null;
    const key = name.toLowerCase();
    if (Object.hasOwn(extra, key)) return extra[key];
    if (Object.hasOwn(brandLogos, key))
        return brandLogos[key as keyof typeof brandLogos];

    return brandMark(name);
}

export function externalLogoTitle(name: string): string {
    return externalMark(name)?.title ?? name;
}
