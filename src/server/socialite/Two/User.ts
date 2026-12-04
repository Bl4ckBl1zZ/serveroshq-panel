/**
 * Laravel\Socialite\Two\User (vendor/laravel/socialite/src/Two/User.php): an OAuth 2
 * user with its tokens.
 */
import { AbstractUser } from '../AbstractUser';

export class User extends AbstractUser {
    static override phpClass = 'Laravel\\Socialite\\Two\\User';

    token: string | null = null;
    refreshToken: string | null = null;
    expiresIn: number | null = null;
    approvedScopes: string[] | null = null;

    static fake(attributes: Record<string, unknown> = {}): User {
        const merged: Record<string, unknown> = {
            id: '123456789',
            nickname: 'testuser',
            name: 'Test User',
            email: 'test@example.com',
            avatar: 'https://example.com/avatar.jpg',
            token: 'fake-token',
            refreshToken: 'fake-refresh-token',
            expiresIn: 3600,
            approvedScopes: [],
            ...attributes,
        };
        return new User()
            .setRaw(merged)
            .map(merged)
            .setToken(merged.token as string | null)
            .setRefreshToken(merged.refreshToken as string | null)
            .setExpiresIn(merged.expiresIn as number | null)
            .setApprovedScopes(merged.approvedScopes as string[] | null);
    }

    setToken(token: string | null): this {
        this.token = token;
        return this;
    }

    setRefreshToken(refreshToken: string | null): this {
        this.refreshToken = refreshToken;
        return this;
    }

    setExpiresIn(expiresIn: number | null): this {
        this.expiresIn = expiresIn;
        return this;
    }

    setApprovedScopes(approvedScopes: string[] | null): this {
        this.approvedScopes = approvedScopes;
        return this;
    }
}
