/**
 * The sendmail transport (Symfony's SendmailTransport): `-bs` speaks SMTP over the command's
 * stdin and stdout, `-t` pipes the message in with -f and the recipients. Fake sendmail scripts
 * record what they get.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setConfig } from '@/server/laravel/config';
import { Mail, TransportException } from '@/server/mail';
import { SendmailTransport } from '@/server/mail/transports';
import { TestEmail } from '@/server/mail/TestEmail';

let dir = '';
let smtpScript = '';
let pipeScript = '';

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sendmail-'));
    smtpScript = path.join(dir, 'smtp.sh');
    // A tiny SMTP server on stdio: records the session, answers like sendmail -bs.
    fs.writeFileSync(
        smtpScript,
        `#!/bin/sh
out="$(dirname "$0")/smtp.log"
: > "$out"
printf '220 fake ESMTP\\r\\n'
data=0
while IFS= read -r line; do
  line=$(printf '%s' "$line" | tr -d '\\r')
  printf '%s\\n' "$line" >> "$out"
  if [ "$data" = 1 ]; then
    if [ "$line" = "." ]; then data=0; printf '250 queued\\r\\n'; fi
    continue
  fi
  case "$line" in
    EHLO*) printf '250-fake\\r\\n250 8BITMIME\\r\\n' ;;
    DATA) data=1; printf '354 go\\r\\n' ;;
    QUIT) printf '221 bye\\r\\n'; exit 0 ;;
    "RCPT TO:<nobody@example.com>") printf '550 no such user\\r\\n' ;;
    *) printf '250 ok\\r\\n' ;;
  esac
done
`,
        { mode: 0o755 },
    );
    pipeScript = path.join(dir, 'pipe.sh');
    fs.writeFileSync(pipeScript, `#!/bin/sh\nprintf '%s\\n' "$@" > "$(dirname "$0")/args.log"\ncat > "$(dirname "$0")/stdin.log"\n`, { mode: 0o755 });
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the sendmail transport', () => {
    it('sends over SMTP on the command stdio with -bs', async () => {
        setConfig({ 'mail.mailers.sendmail': { transport: 'sendmail', path: `${smtpScript} -bs -i` }, 'mail.from': { address: 'panel@serveros.test', name: 'ServerOS' } });
        const sent = await Mail.mailer('sendmail').to('ada@example.com').send(new TestEmail());
        expect(sent).not.toBeNull();
        const log = fs.readFileSync(path.join(dir, 'smtp.log'), 'utf8').split('\n');
        expect(log[0]).toMatch(/^EHLO /);
        expect(log).toContain('MAIL FROM:<panel@serveros.test>');
        expect(log).toContain('RCPT TO:<ada@example.com>');
        expect(log).toContain('Subject: ServerOS test email');
        expect(log.at(-2)).toBe('QUIT');
    });

    it('turns a refused recipient into a TransportException', async () => {
        setConfig({ 'mail.mailers.sendmail': { transport: 'sendmail', path: `${smtpScript} -bs` }, 'mail.from': { address: 'panel@serveros.test', name: 'ServerOS' } });
        await expect(Mail.mailer('sendmail').to('nobody@example.com').send(new TestEmail())).rejects.toThrow(TransportException);
    });

    it('pipes the message in with -f and the recipients with -t', async () => {
        setConfig({ 'mail.mailers.sendmail': { transport: 'sendmail', path: `${pipeScript} -t -i` }, 'mail.from': { address: 'panel@serveros.test', name: 'ServerOS' } });
        await Mail.mailer('sendmail').to('ada@example.com').send(new TestEmail());
        expect(fs.readFileSync(path.join(dir, 'args.log'), 'utf8').split('\n').filter(Boolean)).toEqual(['-i', '-fpanel@serveros.test', '--', 'ada@example.com']);
        const stdin = fs.readFileSync(path.join(dir, 'stdin.log'), 'utf8');
        expect(stdin).toContain('Subject: ServerOS test email');
        expect(stdin).toContain('To: ada@example.com');
        expect(stdin).not.toContain('\r\n');
    });

    it('fails when the command fails, and refuses commands without -bs or -t', async () => {
        setConfig({ 'mail.mailers.sendmail': { transport: 'sendmail', path: `${path.join(dir, 'missing')} -t` }, 'mail.from': { address: 'panel@serveros.test', name: 'ServerOS' } });
        await expect(Mail.mailer('sendmail').to('ada@example.com').send(new TestEmail())).rejects.toThrow(/Process failed with exit code 127/);
        expect(() => new SendmailTransport('/usr/sbin/sendmail -oi')).toThrow('Unsupported sendmail command flags "/usr/sbin/sendmail -oi"');
    });
});
