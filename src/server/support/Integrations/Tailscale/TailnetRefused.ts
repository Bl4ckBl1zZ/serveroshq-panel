/**
 * App\Support\Integrations\Tailscale\TailnetRefused: why a machine can't be put on a
 * tailnet or taken off right now, in words a person can act on; manual when running the
 * commands by hand would work.
 */
export class TailnetRefused extends Error {
    static readonly phpClass = 'App\\Support\\Integrations\\Tailscale\\TailnetRefused';

    constructor(
        message: string,
        readonly manual = false,
    ) {
        super(message);
        this.name = 'TailnetRefused';
    }
}
