/** config/security.php: the CVE watcher (security:cves). */
import { boolval, intval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

const securityConfig = (): Cfg => ({
    cves: {
        enabled: boolval(env('CVE_WATCH', true)),
        // A workspace gets at most one email in this many hours, unless one is being exploited.
        email_every_hours: intval(env('CVE_EMAIL_EVERY_HOURS', 20)),
        // Machines matched again at least this often, for newly published CVEs.
        rescan_hours: intval(env('CVE_RESCAN_HOURS', 12)),
        // NVD's critical CVEs and CISA's exploited list reach Discord only for these
        // (vendor or product, lowercased, letters and digits only).
        watchlist: [
            'linux', 'linuxkernel', 'kernel', 'ubuntu', 'debian', 'almalinux', 'rockylinux',
            'openssh', 'openssl', 'glibc', 'sudo', 'systemd', 'polkit', 'pam', 'linuxpam', 'bash', 'xz', 'xzutils', 'zlib',
            'curl', 'libcurl', 'gnutls', 'libssh', 'libssh2', 'libxml2', 'expat', 'libexpat', 'sqlite', 'git', 'vim', 'rsync', 'cups',
            'nginx', 'httpserver', 'httpd', 'apachehttpserver', 'tomcat', 'caddy', 'traefik', 'haproxy', 'varnish', 'squid', 'envoy',
            'docker', 'dockerengine', 'dockerdesktop', 'moby', 'runc', 'containerd', 'podman', 'buildkit', 'kubernetes', 'etcd', 'crio',
            'postgresql', 'mysql', 'mysqlserver', 'mariadb', 'redis', 'valkey', 'mongodb', 'memcached', 'rabbitmq', 'elasticsearch', 'minio',
            'php', 'nodejs', 'node', 'python', 'cpython', 'ruby', 'go', 'golang', 'openjdk', 'java',
            'exim', 'postfix', 'dovecot', 'bind', 'bind9', 'unbound', 'dnsmasq', 'samba', 'chrony', 'ntp',
            'openvpn', 'wireguard', 'strongswan', 'grafana', 'gitea', 'gitlab', 'jenkins', 'cockpit', 'webmin', 'nextcloud', 'wordpress',
        ],
    },
});

export default securityConfig;
