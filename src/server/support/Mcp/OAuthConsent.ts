/** App\Support\Mcp\OAuthConsent: what the consent page shows (props) and keeps for approval (pending). */
export class OAuthConsent {
    constructor(
        readonly pending: Record<string, unknown>,
        readonly props: Record<string, unknown>,
    ) {}
}
