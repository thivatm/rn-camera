// Creates Mux direct uploads for the rn-camera example app.
//
// POST /uploads  { recordingId, metadata? }  ->  { url }
// GET  /health                                ->  { ok: true }
//
// Mux credentials stay on this server, never in the app.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

const {
    MUX_TOKEN_ID,
    MUX_TOKEN_SECRET,
    API_KEY,
    PORT = '3000',
    // Must outlast the longest recording plus the upload left after it stops.
    UPLOAD_TIMEOUT_SECONDS = '14400',
    CORS_ORIGIN = '*',
    PLAYBACK_POLICY = 'public',
} = process.env;

if (!MUX_TOKEN_ID || !MUX_TOKEN_SECRET) {
    console.error('Set MUX_TOKEN_ID and MUX_TOKEN_SECRET.');
    process.exit(1);
}
if (!API_KEY) {
    console.warn(
        'API_KEY is not set: anyone who finds this server can create uploads.'
    );
}

const muxAuth =
    'Basic ' +
    Buffer.from(`${MUX_TOKEN_ID}:${MUX_TOKEN_SECRET}`).toString('base64');

async function createUpload(recordingId) {
    const res = await fetch('https://api.mux.com/video/v1/uploads', {
        method: 'POST',
        headers: {
            'Authorization': muxAuth,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            cors_origin: CORS_ORIGIN,
            timeout: Number(UPLOAD_TIMEOUT_SECONDS),
            new_asset_settings: {
                playback_policies: [PLAYBACK_POLICY],
                // Lets you match the Mux asset back to the app's Recording.
                passthrough: recordingId,
            },
        }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(`Mux replied ${res.status}: ${JSON.stringify(body)}`);
    }
    return { url: body.data.url, uploadId: body.data.id };
}

function authorized(req) {
    if (!API_KEY) return true;
    const given = Buffer.from(req.headers['x-api-key'] ?? '');
    const expected = Buffer.from(API_KEY);
    return (
        given.length === expected.length && timingSafeEqual(given, expected)
    );
}

async function readJson(req) {
    let raw = '';
    for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 64 * 1024) throw new Error('Body too large');
    }
    return raw ? JSON.parse(raw) : {};
}

function send(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
        return send(res, 200, { ok: true });
    }
    if (req.method !== 'POST' || req.url !== '/uploads') {
        return send(res, 404, { error: 'Not found' });
    }
    if (!authorized(req)) {
        return send(res, 401, { error: 'Unauthorized' });
    }

    let body;
    try {
        body = await readJson(req);
    } catch {
        return send(res, 400, { error: 'Invalid JSON body' });
    }
    const { recordingId } = body;
    if (typeof recordingId !== 'string' || recordingId.length === 0) {
        return send(res, 400, { error: 'recordingId is required' });
    }

    try {
        const { url, uploadId } = await createUpload(recordingId);
        console.log(`Created upload ${uploadId} for ${recordingId}`);
        send(res, 200, { url });
    } catch (e) {
        console.error(e);
        send(res, 502, { error: 'Could not create the upload' });
    }
});

server.listen(Number(PORT), () => {
    console.log(`Listening on :${PORT}`);
});
