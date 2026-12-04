/**
 * The outside world of the upgrade simulation, on 127.0.0.1:$FAKE_PORT: the n8n API the seeded
 * integration points at, the daemon gateway's internal API, and the URLs monitors and workflow
 * steps call. It records every request; GET /__requests lists them, DELETE /__requests clears.
 *
 *   node --import tsx e2e/upgrade/fake-provider.ts <port>
 */
import http from 'node:http';

interface Seen {
    method: string;
    path: string;
    headers: http.IncomingHttpHeaders;
    body: string;
    at: number;
}

const port = Number(process.argv[2] ?? process.env.FAKE_PORT ?? 3521);
let seen: Seen[] = [];

const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
        const path = req.url ?? '/';
        const send = (status: number, data: unknown) => {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        };
        if (path === '/__requests') {
            if (req.method === 'DELETE') seen = [];
            return send(200, seen);
        }
        seen.push({ method: req.method ?? 'GET', path, headers: req.headers, body, at: Date.now() });
        if (path.startsWith('/n8n/api/v1/workflows')) return send(200, { data: [{ id: 'wf1', name: 'Sim workflow', active: true, nodes: [] }], nextCursor: null });
        if (/^\/gateway\/machines\/[^/]+\/commands$/.test(path)) return send(202, { accepted: true });
        if (/^\/gateway\/machines\/[^/]+\/control$/.test(path)) return send(200, { ok: true });
        if (path.startsWith('/monitor')) {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            return res.end('<html><body>ok</body></html>');
        }
        return send(200, { ok: true });
    });
});

server.listen(port, '127.0.0.1', () => console.log(`fake provider on 127.0.0.1:${port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
