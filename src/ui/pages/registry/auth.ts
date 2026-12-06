/** Ported pages under resources/js/pages/auth (one line each). */
import type { PageLoaders } from './types';

export const authPages: PageLoaders = {
    'auth/AcceptInvitation': () => import('../auth/AcceptInvitation'),
    'auth/ConfirmPassword': () => import('../auth/ConfirmPassword'),
    'auth/ForgotPassword': () => import('../auth/ForgotPassword'),
    'auth/GoogleSignInRequired': () => import('../auth/GoogleSignInRequired'),
    'auth/JoinRequested': () => import('../auth/JoinRequested'),
    'auth/Login': () => import('../auth/Login'),
    'auth/OAuthAuthorize': () => import('../auth/OAuthAuthorize'),
    'auth/Register': () => import('../auth/Register'),
    'auth/ResetPassword': () => import('../auth/ResetPassword'),
    'auth/SsoChooser': () => import('../auth/SsoChooser'),
    'auth/SsoLink': () => import('../auth/SsoLink'),
    'auth/SsoRequired': () => import('../auth/SsoRequired'),
    'auth/TwoFactorChallenge': () => import('../auth/TwoFactorChallenge'),
    'auth/VerifyEmail': () => import('../auth/VerifyEmail'),
};
