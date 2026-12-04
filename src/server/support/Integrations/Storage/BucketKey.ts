/** App\Support\Integrations\Storage\BucketKey: S3 credentials ServerOS made for one bucket, and how to delete them again. */
export class BucketKey {
    constructor(
        readonly id: string,
        readonly accessKey: string,
        readonly secretKey: string,
        readonly kind: string,
    ) {}
}
