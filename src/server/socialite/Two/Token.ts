/** Laravel\Socialite\Two\Token: a refreshed access token. */
export class Token {
    static phpClass = 'Laravel\\Socialite\\Two\\Token';

    constructor(
        public token: string | null,
        public refreshToken: string | null,
        public expiresIn: number | null,
        public approvedScopes: string[],
    ) {}
}
