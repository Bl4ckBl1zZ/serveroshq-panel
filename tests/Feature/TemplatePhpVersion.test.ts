/** tests/Feature/TemplatePhpVersionTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { DaemonJob } from '@/server/models/DaemonJob';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { MachineFactory } from '@tests/factories';
import { pestTest } from '@tests/harness';

pestTest(
    'the PHP to build on comes from the project’s Laravel, else its php constraint',
    {
        'Laravel 8 pins libraries that break on 8.2': [{ php: '^7.3|^8.0', 'laravel/framework': '^8.65' }, '8.1'],
        'Laravel 6': [{ php: '^7.2', 'laravel/framework': '^6.0' }, '7.4'],
        'Laravel 9': [{ 'laravel/framework': '^9.19' }, '8.2'],
        'Laravel 10': [{ 'laravel/framework': '^10.10' }, '8.3'],
        'Laravel 11 and newer: the newest': [{ php: '^8.2', 'laravel/framework': '^11.0' }, '8.4'],
        'a plain PHP project on 7.4': [{ php: '^7.4' }, '7.4'],
        'a range up to 8.1': [{ php: '>=7.4 <8.2' }, '8.1'],
        'open-ended': [{ php: '>=8.0' }, '8.4'],
        'an or': [{ php: '~7.4 || ~8.0' }, '8.4'],
        'nothing pinned': [{}, '8.4'],
        'a wildcard': [{ php: '8.1.*' }, '8.1'],
        'an exact minor': [{ php: '8.2' }, '8.2'],
        'a tilde with a patch': [{ php: '~8.1.0' }, '8.1'],
        'at most': [{ php: '<=8.2' }, '8.2'],
        'a closed range': [{ php: '>=7.4 <=8.1' }, '8.1'],
        'a hyphen range': [{ php: '8.1 - 8.2' }, '8.2'],
        'more than': [{ php: '>8.2' }, '8.4'],
        'a comma': [{ php: '>=7.4,<8.0' }, '7.4'],
    } as Record<string, [Record<string, string>, string]>,
    (require: Record<string, string>, php: string) => {
        expect(RepositoryDetector.phpFor({ require })[0]).toBe(php);
    },
);

test('an old Laravel app is detected with its PHP version and a health check it has', () => {
    const match = RepositoryDetector.make().match(['composer.json', 'artisan'], {
        'composer.json': JSON.stringify({ require: { php: '^7.3|^8.0', 'laravel/framework': '^8.65' } }),
    });

    expect(match).toMatchObject({ template: 'laravel', php: '8.1', healthPath: '/' });

    const fresh = RepositoryDetector.make().match(['composer.json', 'artisan'], {
        'composer.json': JSON.stringify({ require: { php: '^8.2', 'laravel/framework': '^12.0' } }),
    })!;
    expect(fresh.php).toBe('8.4');
    expect(fresh).not.toHaveProperty('healthPath');
});

test('a PHP template builds on the PHP version asked for', async () => {
    const template = ServiceTemplateCatalog.make().find('laravel')!;
    const machine = await MachineFactory.new().create();
    const input = { service: 'shop', repo: 'https://github.com/acme/shop.git', commit: 'a'.repeat(40) };

    const defaults = (await TemplateDeployment.make(template, machine, input)).job().files as Record<string, string>;
    const old = (await TemplateDeployment.make(template, machine, { ...input, php: '8.1' })).job().files as Record<string, string>;

    expect(defaults['.serveros/Dockerfile']).toContain('FROM serversideup/php:8.4-fpm-nginx');
    expect(old['.serveros/Dockerfile']).toContain('FROM serversideup/php:8.1-fpm-nginx');
    expect(old['.serveros/Dockerfile']).not.toContain('8.4-fpm-nginx');
    expect(TemplateDeployment.usesPhp(template)).toBe(true);
    expect(TemplateDeployment.usesPhp(ServiceTemplateCatalog.make().find('postgres')!)).toBe(false);
});

test('deploying a template again keeps the secrets it generated last time, unless new ones are given', async () => {
    const template = ServiceTemplateCatalog.make().find('postgres')!;
    const machine = await MachineFactory.new().create();
    const running = { services: [{ key: 'docker:pg', name: 'serveros-db-postgres-1', status: 'running', details: { compose_project: 'serveros-db' } }] };
    await machine.forceFill({ inventory: running }).save();

    const first = await TemplateDeployment.make(template, machine, { service: 'db' });
    const password = first.env.POSTGRES_PASSWORD;
    expect(password).not.toBe('');
    expect(first.generated.map((g) => g.key)).toContain('POSTGRES_PASSWORD');
    expect(first.kept).toEqual([]);
    await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'db', state: 'failed', log: [], command: { job: first.job() } });

    const again = await TemplateDeployment.make(template, machine, { service: 'db' });
    expect(again.env.POSTGRES_PASSWORD).toBe(password);
    expect(again.kept).toContain('POSTGRES_PASSWORD');
    expect(again.generated.map((g) => g.key)).not.toContain('POSTGRES_PASSWORD');

    const chosen = await TemplateDeployment.make(template, machine, { service: 'db', env: { POSTGRES_PASSWORD: 'brand-new-one' } });
    expect(chosen.env.POSTGRES_PASSWORD).toBe('brand-new-one');

    await machine.forceFill({ inventory: { services: [] } }).save();
    const fresh = await TemplateDeployment.make(template, (await machine.fresh())!, { service: 'db' });
    expect(fresh.env.POSTGRES_PASSWORD).not.toBe(password);
    expect(fresh.kept).toEqual([]);
    await machine.forceFill({ inventory: running }).save();

    expect((await TemplateDeployment.make(template, machine, { service: 'other' })).env.POSTGRES_PASSWORD).not.toBe(password);
    expect((await TemplateDeployment.make(template, await MachineFactory.new().create(), { service: 'db' })).env.POSTGRES_PASSWORD).not.toBe(password);
});
