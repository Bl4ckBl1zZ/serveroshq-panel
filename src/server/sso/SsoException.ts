/** App\Sso\SsoException (app/Sso/SsoException.php): a sign-in that can't go on, with what to tell the person and, for the log, why. */
export class SsoException extends Error {
    static phpClass = 'App\\Sso\\SsoException';

    constructor(
        message: string,
        readonly detail: string | null = null,
    ) {
        super(message);
        this.name = 'SsoException';
    }
}
