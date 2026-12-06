/** config/sso.php: single sign-on. */
import { env, type Cfg } from './helpers';

const ssoConfig = (): Cfg => ({
    allow_insecure_urls: Boolean(env('SSO_ALLOW_INSECURE_URLS', false)),

    leeway: 60,
});

export default ssoConfig;
