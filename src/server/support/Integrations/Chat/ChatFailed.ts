/** App\Support\Integrations\Chat\ChatFailed: a chat that didn't take a message, in words a person can act on. Never carries a token. */
export class ChatFailed extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ChatFailed';
    }
}
