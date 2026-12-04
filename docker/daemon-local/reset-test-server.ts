/**
 * The panel side of reset-test-server.sh: forget the machine enrolled with the token in
 * storage/app/private/daemon-local-token, and the token. Run from the repo root:
 *   npx tsx docker/daemon-local/reset-test-server.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { loadEnvFiles } from '@/server/laravel/env';
import { storagePath } from '@/server/laravel/paths';

loadEnvFiles();
const file = storagePath('app/private/daemon-local-token');
if (fs.existsSync(file)) {
    const { connect } = await import('@/server/db');
    await connect();
    await import('@/server/models');
    const { DaemonEnrolment } = await import('@/server/models/DaemonEnrolment');
    const { Machine } = await import('@/server/models/Machine');
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file, 'utf8').trim()).digest('hex');
    const enrolment = await DaemonEnrolment.query().where('token_hash', hash).first();
    if (enrolment !== null) {
        if (enrolment.machine_id !== null) await Machine.query().whereKey(enrolment.machine_id).delete();
        await enrolment.delete();
    }
    fs.unlinkSync(file);
}
process.exit(0);
