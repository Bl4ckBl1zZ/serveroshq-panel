/** App\Support\Auth\PublicMailDomains (app/Support/Auth/PublicMailDomains.php): mail domains anyone can sign up on. */
export class PublicMailDomains {
    static phpClass = 'App\\Support\\Auth\\PublicMailDomains';

    static readonly DOMAINS: readonly string[] = [
        'gmail.com', 'googlemail.com', 'google.com',
        'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'live.co.uk', 'msn.com', 'passport.com',
        'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com',
        'icloud.com', 'me.com', 'mac.com',
        'proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me',
        'aol.com', 'aim.com',
        'gmx.com', 'gmx.net', 'gmx.de', 'web.de',
        'mail.com', 'email.com', 'zoho.com', 'zohomail.com', 'yandex.com', 'yandex.ru', 'mail.ru',
        'tutanota.com', 'tuta.io', 'fastmail.com', 'hey.com', 'qq.com', '163.com', '126.com',
        'btinternet.com', 'sky.com', 'virginmedia.com', 'comcast.net', 'verizon.net', 'att.net',
    ];

    static is(domain: string): boolean {
        return PublicMailDomains.DOMAINS.includes(domain.replace(/\.+$/, '').toLowerCase());
    }
}
