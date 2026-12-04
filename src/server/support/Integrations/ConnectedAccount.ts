/**
 * App\Support\Integrations\ConnectedAccount (app/Support/Integrations/ConnectedAccount.php):
 * what verify() learned about the account: a name to suggest for it, facts kept as
 * the integration's meta (never secrets), and connect fields it settled that the
 * person left empty, kept with the credentials.
 */
export class ConnectedAccount {
    constructor(
        readonly label: string,
        readonly meta: Record<string, string | number | boolean | null> = {},
        readonly credentials: Record<string, string> = {},
    ) {}
}
