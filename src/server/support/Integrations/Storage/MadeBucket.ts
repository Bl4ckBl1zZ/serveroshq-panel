/** App\Support\Integrations\Storage\MadeBucket: a bucket the provider made, and where its S3 API is. */
export class MadeBucket {
    constructor(
        readonly name: string,
        readonly endpoint: string,
        readonly region: string,
        readonly id: string | null = null,
        readonly location: string | null = null,
        readonly jurisdiction: string | null = null,
    ) {}
}
