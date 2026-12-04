/** Laravel\Socialite\Two\InvalidStateException: the callback's `state` doesn't match the session's. */
export class InvalidStateException extends Error {
    static phpClass = 'Laravel\\Socialite\\Two\\InvalidStateException';

    constructor(message = '') {
        super(message);
        this.name = 'InvalidStateException';
    }
}
