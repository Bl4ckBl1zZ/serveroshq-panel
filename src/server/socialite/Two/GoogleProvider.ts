/**
 * Laravel\Socialite\Two\GoogleProvider (vendor/laravel/socialite/src/Two/GoogleProvider.php).
 */
import { Jwt } from '@/server/support/Auth/Jwt';
import { AbstractProvider } from './AbstractProvider';
import { Token } from './Token';
import { User } from './User';

type Bag = Record<string, unknown>;

const get = (data: Bag, key: string): unknown => data[key] ?? null;

export class GoogleProvider extends AbstractProvider {
    static override phpClass = 'Laravel\\Socialite\\Two\\GoogleProvider';

    protected override scopeSeparator = ' ';
    protected override scopesList = ['openid', 'profile', 'email'];

    protected getAuthUrl(state: string | null): string {
        return this.buildAuthUrlFromBase('https://accounts.google.com/o/oauth2/auth', state);
    }

    protected getTokenUrl(): string {
        return 'https://www.googleapis.com/oauth2/v4/token';
    }

    protected async getUserByToken(token: string): Promise<Bag> {
        if (this.isJwtToken(token)) return this.getUserFromJwtToken(token);

        const response = await this.getHttpClient()
            .withHeaders({ Accept: 'application/json', Authorization: `Bearer ${token}` })
            .get('https://www.googleapis.com/oauth2/v3/userinfo', { prettyPrint: 'false' });
        response.throw();
        return (JSON.parse(response.body() || 'null') as Bag | null) ?? {};
    }

    override async refreshToken(refreshToken: string): Promise<Token> {
        const response = await this.getRefreshTokenResponse(refreshToken);
        return new Token(
            (response.access_token as string | undefined) ?? null,
            (response.refresh_token as string | undefined) ?? refreshToken,
            (response.expires_in as number | undefined) ?? null,
            String(response.scope ?? '').split(this.scopeSeparator),
        );
    }

    protected mapUserToObject(user: Bag): User {
        // Deprecated in Socialite 4.0, kept for backwards compatibility.
        user.id = get(user, 'sub');
        user.verified_email = get(user, 'email_verified');
        user.link = get(user, 'profile');

        const avatarUrl = get(user, 'picture');
        return new User().setRaw(user).map({
            id: get(user, 'sub'),
            nickname: get(user, 'nickname'),
            name: get(user, 'name'),
            email: get(user, 'email'),
            avatar: avatarUrl,
            avatar_original: avatarUrl,
        });
    }

    protected isJwtToken(token: string): boolean {
        return (token.match(/\./g) ?? []).length === 2 && token.length > 100;
    }

    protected async getUserFromJwtToken(idToken: string): Promise<Bag> {
        try {
            const user = Jwt.decode(idToken, Jwt.parseKeySet(await this.getGoogleJwks()));
            if (user.iss === undefined || user.iss === null || user.iss !== 'https://accounts.google.com') throw new Error('Invalid ID token issuer.');
            if (user.aud === undefined || user.aud === null || user.aud !== this.clientId) throw new Error('Invalid ID token audience.');
            return user;
        } catch (e) {
            throw new Error(`Failed to verify Google JWT token: ${(e as Error).message}`);
        }
    }

    protected async getGoogleJwks(): Promise<Bag> {
        const response = await this.getHttpClient().get('https://www.googleapis.com/oauth2/v3/certs');
        response.throw();
        return (JSON.parse(response.body() || 'null') as Bag | null) ?? {};
    }
}
