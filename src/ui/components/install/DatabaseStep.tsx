/** resources/js/components/install/DatabaseStep.vue */
import { useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import InputError from '@/ui/components/InputError';
import PasswordInput from '@/ui/components/PasswordInput';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Form, router } from '@/ui/lib/inertia';
import { postJson, postLines } from '@/ui/lib/install';
import { cn } from '@/ui/lib/utils';
import CheckRow from './CheckRow';
import StatusLine from './StatusLine';
import StepHeading from './StepHeading';
import * as ui from './styles';
import { stepUrl } from './types';
import type { DatabaseDriver, DatabaseProps, Status } from './types';

export default function DatabaseStep({ database, docker }: { database: DatabaseProps; docker: boolean }) {
    const status = database.status;
    const [choosing, setChoosing] = useState(!status.connected && database.editable);
    useWatch(status.connected, (connected) => {
        if (connected) setChoosing(false);
    });

    const [driver, setDriver] = useState<DatabaseDriver>(
        database.drivers[database.settings.driver]
            ? database.settings.driver
            : ((['pgsql', 'mysql', 'sqlite'] as const).find((name) => database.drivers[name]) ?? 'pgsql'),
    );
    const drivers: { key: DatabaseDriver; label: string }[] = [
        { key: 'pgsql', label: 'PostgreSQL' },
        { key: 'mysql', label: trans('MySQL or MariaDB') },
        { key: 'sqlite', label: 'SQLite' },
    ];

    const current = database.settings.driver === driver ? database.settings : null;
    const defaults = {
        host: current?.host ?? '127.0.0.1',
        port: current?.port ?? (driver === 'pgsql' ? '5432' : driver === 'mysql' ? '3306' : ''),
        database: driver === 'sqlite' ? (current?.database ?? database.sqlitePath) : (current?.database ?? 'serveros'),
        username: current?.username ?? 'serveros',
    };

    const inner = useRef<HTMLDivElement>(null);
    const [testing, setTesting] = useState(false);
    const [tested, setTested] = useState<{ status: Status; text: string } | null>(null);
    function clearTested(): void {
        setTested(null);
    }

    function fields(): Record<string, unknown> {
        const form = inner.current?.closest('form') ?? undefined;

        return Object.fromEntries(new FormData(form).entries());
    }

    async function test(): Promise<void> {
        setTesting(true);
        setTested(null);
        try {
            const result = await postJson<{ ok: boolean; message: string }>('/install/database/test', fields());
            setTested({ status: result.ok ? 'ok' : 'fail', text: result.message });
        } catch (error) {
            setTested({ status: 'fail', text: errorMessage(error) });
        } finally {
            setTesting(false);
        }
    }

    const [migrating, setMigrating] = useState(false);
    const [total, setTotal] = useState(0);
    const [done, setDone] = useState(0);
    const [migrateError, setMigrateError] = useState<string | null>(null);

    async function migrate(): Promise<void> {
        setMigrating(true);
        setMigrateError(null);
        setDone(0);
        let finished = false;
        let failed: string | null = null;
        try {
            await postLines('/install/database/migrate', (line) => {
                if ('total' in line) setTotal(line.total);
                if ('done' in line) setDone(line.done);
                if ('finished' in line) finished = true;
                if ('error' in line) {
                    failed = line.error;
                    setMigrateError(line.error);
                }
            });
        } catch (error) {
            failed = errorMessage(error);
            setMigrateError(failed);
        }
        setMigrating(false);
        if (finished && !failed) router.visit('/install');
    }

    const percent = total === 0 ? 0 : Math.round((done / total) * 100);

    const [reloading, setReloading] = useState(false);
    function checkAgain(): void {
        router.reload({
            onStart: () => setReloading(true),
            onFinish: () => setReloading(false),
        });
    }

    const heading = <StepHeading title={trans('Database')} description={trans('Where ServerOS keeps your workspaces, machines and everything else.')} />;

    if (status.ready && !choosing) {
        return (
            <>
                {heading}
                <ul className={ui.rows}>
                    <CheckRow status="ok">
                        <p className="text-fg-muted">
                            <span className="font-medium text-fg-primary">{trans('Already set up.')}</span>
                            {' ' +
                                (database.settings.driver === 'sqlite'
                                    ? trans(':driver, in :file.', {
                                          driver: database.settings.label,
                                          file: String(database.settings.database ?? ''),
                                      })
                                    : trans(':driver, :database on :host.', {
                                          driver: database.settings.label,
                                          database: String(database.settings.database ?? ''),
                                          host: String(database.settings.host ?? ''),
                                      }))}
                        </p>
                    </CheckRow>
                </ul>
                <div className="flex gap-2">
                    <DashButton href={stepUrl('check')} className={ui.button} label={trans('Back')} />
                    {database.editable ? (
                        <button type="button" className={ui.ghostButton} onClick={() => setChoosing(true)}>
                            {trans('Use another database')}
                        </button>
                    ) : null}
                    <DashButton variant="primary" href={stepUrl('address')} className={cn(ui.button, 'grow')} label={trans('Continue')} />
                </div>
            </>
        );
    }

    if (status.connected && !choosing) {
        return (
            <>
                {heading}
                <ul className={ui.rows}>
                    <CheckRow status="ok">
                        <p className="text-fg-muted">
                            <span className="font-medium text-fg-primary">{trans('Connected to :driver.', { driver: database.settings.label })}</span>
                            {' ' + trans('Next, ServerOS sets up its tables (:count steps). It takes a minute or so.', { count: String(status.pending) })}
                        </p>
                        {migrating || done > 0 ? (
                            <div className="flex flex-col gap-1.5">
                                <div className="h-1.5 overflow-hidden rounded-full bg-edge-tile" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                                    <div className="h-full rounded-full bg-dash-blue transition-[width] duration-200" style={{ width: `${percent}%` }} />
                                </div>
                                <p className={ui.hint}>{trans(':done of :total done', { done: String(done), total: String(total) })}</p>
                            </div>
                        ) : null}
                        <InputError message={migrateError ?? undefined} />
                    </CheckRow>
                </ul>
                <div className="flex gap-2">
                    <DashButton href={stepUrl('check')} className={ui.button} label={trans('Back')} />
                    {database.editable ? (
                        <button type="button" className={ui.ghostButton} disabled={migrating} onClick={() => setChoosing(true)}>
                            {trans('Use another database')}
                        </button>
                    ) : null}
                    <DashButton
                        variant="primary"
                        className={cn(ui.button, 'grow')}
                        label={migrateError ? trans('Try again') : trans('Set up the tables')}
                        loading={migrating}
                        onClick={() => void migrate()}
                    />
                </div>
            </>
        );
    }

    if (!database.editable) {
        return (
            <>
                {heading}
                <ul className={ui.rows}>
                    <CheckRow status="fail">
                        <p className="text-fg-primary">{status.error}</p>
                        <p className="text-fg-secondary">
                            {docker
                                ? trans('The install sets the database itself. See what the db container says: serveros-panel logs db')
                                : trans('The database settings come from outside the panel, so fix them there (DB_* settings), then check again.')}
                        </p>
                    </CheckRow>
                </ul>
                <div className="flex gap-2">
                    <DashButton href={stepUrl('check')} className={ui.button} label={trans('Back')} />
                    <DashButton variant="primary" className={cn(ui.button, 'grow')} label={trans('Check again')} loading={reloading} onClick={checkAgain} />
                </div>
            </>
        );
    }

    return (
        <>
            {heading}
            <Form action="/install/database" method="post" className="flex flex-col gap-4" onBefore={clearTested}>
                {({ errors, processing }) => (
                    <>
                        <div ref={inner} className="contents">
                            <div className="ds-segments w-full!" role="group" aria-label={trans('Database')}>
                                {drivers.map((option) => (
                                    <button
                                        key={option.key}
                                        type="button"
                                        className="flex-1 cursor-pointer justify-center px-0! text-[13px]!"
                                        aria-pressed={driver === option.key}
                                        disabled={!database.drivers[option.key]}
                                        title={database.drivers[option.key] ? undefined : trans('The panel can’t talk to this one yet: see the server check.')}
                                        onClick={() => setDriver(option.key)}
                                    >
                                        {option.label}
                                    </button>
                                ))}
                            </div>
                            <input type="hidden" name="driver" value={driver} />

                            {driver === 'sqlite' ? (
                                <div className="flex flex-col gap-2">
                                    <Label htmlFor="database" className={ui.label}>
                                        {trans('Database file')}
                                    </Label>
                                    <Input
                                        id="database"
                                        key={`database-${driver}`}
                                        name="database"
                                        required
                                        defaultValue={defaults.database}
                                        className={cn(ui.field, 'font-ui-mono text-[12.5px]')}
                                    />
                                    <p className={ui.hint}>{trans('A file on this server, made if it isn’t there. Fine for trying it out; use PostgreSQL for a team.')}</p>
                                    <InputError message={errors.database} />
                                </div>
                            ) : (
                                <>
                                    <div className="grid grid-cols-[1fr_6rem] gap-3">
                                        <div className="flex flex-col gap-2">
                                            <Label htmlFor="host" className={ui.label}>
                                                {trans('Host')}
                                            </Label>
                                            <Input id="host" key={`host-${driver}`} name="host" required className={ui.field} defaultValue={defaults.host} />
                                        </div>
                                        <div className="flex flex-col gap-2">
                                            <Label htmlFor="port" className={ui.label}>
                                                {trans('Port')}
                                            </Label>
                                            <Input id="port" key={`port-${driver}`} name="port" inputMode="numeric" className={ui.field} defaultValue={String(defaults.port)} />
                                        </div>
                                    </div>
                                    <InputError message={errors.host ?? errors.port} />
                                    <div className="flex flex-col gap-2">
                                        <Label htmlFor="database" className={ui.label}>
                                            {trans('Database name')}
                                        </Label>
                                        <Input id="database" key={`database-${driver}`} name="database" required className={ui.field} defaultValue={defaults.database ?? ''} />
                                        <InputError message={errors.database} />
                                    </div>
                                    <div className="flex flex-col gap-2">
                                        <Label htmlFor="username" className={ui.label}>
                                            {trans('Username')}
                                        </Label>
                                        <Input id="username" key={`username-${driver}`} name="username" autoComplete="off" className={ui.field} defaultValue={defaults.username} />
                                        <InputError message={errors.username} />
                                    </div>
                                    <div className="flex flex-col gap-2">
                                        <Label htmlFor="db_password" className={ui.label}>
                                            {trans('Password')}
                                        </Label>
                                        <PasswordInput
                                            id="db_password"
                                            name="db_password"
                                            autoComplete="new-password"
                                            className={cn(ui.field, 'pr-10')}
                                            placeholder={database.hasPassword ? trans('Leave empty to keep the saved one') : ''}
                                        />
                                        <InputError message={errors.db_password} />
                                    </div>
                                </>
                            )}
                        </div>

                        {tested || errors.connection ? (
                            <StatusLine status={errors.connection ? 'fail' : (tested?.status ?? 'fail')}>
                                <p className="text-fg-secondary">{errors.connection ?? tested?.text}</p>
                            </StatusLine>
                        ) : null}

                        <div className="flex gap-2">
                            <DashButton href={stepUrl('check')} className={ui.button} label={trans('Back')} />
                            <DashButton className={ui.button} label={trans('Test connection')} loading={testing} disabled={processing} onClick={() => void test()} />
                            <DashButton variant="primary" type="submit" className={cn(ui.button, 'grow')} label={trans('Save')} loading={processing} disabled={testing} />
                        </div>
                    </>
                )}
            </Form>
        </>
    );
}
