#!/usr/bin/env node
// Runs the mock resumable server for manual testing with the example app.
//
//   yarn mock-server                     # http://127.0.0.1:8787
//   yarn mock-server --host 0.0.0.0      # reachable from a phone on your LAN
//   yarn mock-server --port 9000 --quiet
//
// Needs Node 22.18+ (it imports server.ts with Node's built-in type stripping).
import { parseArgs } from 'node:util';
import { startMockResumableServer } from './server.ts';

const { values } = parseArgs({
    options: {
        port: { type: 'string', default: '8787' },
        host: { type: 'string', default: '127.0.0.1' },
        quiet: { type: 'boolean', default: false },
    },
});

startMockResumableServer({
    port: Number(values.port),
    host: values.host,
    verbose: !values.quiet,
}).then((server) => {
    const origin = `http://${values.host}:${values.port}`;
    console.log(`Mock resumable server on ${origin}`);
    console.log(`Upload URL backend: POST ${origin}/__control/uploads`);
    const shutdown = () => server.close().then(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
});
