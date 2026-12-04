/**
 * Laravel\Socialite\Two\GithubProvider (vendor/laravel/socialite/src/Two/GithubProvider.php).
 */
import { AbstractProvider } from './AbstractProvider';
import { User } from './User';

type Bag = Record<string, unknown>;

export class GithubProvider extends AbstractProvider {
    static override phpClass = 'Laravel\\Socialite\\Two\\GithubProvider';

    protected override scopesList = ['user:email'];

    protected getAuthUrl(state: string | null): string {
        return this.buildAuthUrlFromBase('https://github.com/login/oauth/authorize', state);
    }

    protected getTokenUrl(): string {
        return 'https://github.com/login/oauth/access_token';
    }

    protected async getUserByToken(token: string): Promise<Bag> {
        const response = await this.getHttpClient().withHeaders(this.getRequestHeaders(token)).get('https://api.github.com/user');
        response.throw();
        const user = (JSON.parse(response.body() || 'null') as Bag | null) ?? {};

        if (this.scopesList.includes('user:email')) user.email = await this.getEmailByToken(token);

        return user;
    }

    /** The primary, verified address (null when the call fails or there is none). */
    protected async getEmailByToken(token: string): Promise<string | null> {
        let emails: unknown;
        try {
            const response = await this.getHttpClient().withHeaders(this.getRequestHeaders(token)).get('https://api.github.com/user/emails');
            response.throw();
            emails = JSON.parse(response.body() || 'null');
        } catch {
            return null;
        }

        for (const email of Array.isArray(emails) ? (emails as Bag[]) : []) {
            if (email.primary && email.verified) return (email.email as string | undefined) ?? null;
        }
        return null;
    }

    protected mapUserToObject(user: Bag): User {
        return new User().setRaw(user).map({
            id: user.id,
            nodeId: user.node_id,
            nickname: user.login,
            name: user.name ?? null,
            email: user.email ?? null,
            avatar: user.avatar_url,
        });
    }

    protected getRequestHeaders(token: string): Record<string, string> {
        return { Accept: 'application/vnd.github.v3+json', Authorization: `token ${token}` };
    }
}
