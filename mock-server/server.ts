// Mock resumable upload server (spec §5.1, §8): a GCS-style resumable Upload
// URL with fault injection, for the Jest suites and for manual runs of the
// example app (see `cli.mjs`).
//
// Protocol, per Upload URL (`PUT <url>`):
// - Chunk:        `Content-Range: bytes <start>-<end>/*`       → `308` + `Range`
// - Final Chunk:  `Content-Range: bytes <start>-<end>/<total>` → `200`/`201`
// - Status query: empty body, `Content-Range: bytes */*`       → `308` (+ `Range`) or `200`/`201`
// `Range: bytes=0-N` means the Committed Offset is N+1; no `Range` means 0.
// Bytes below the Committed Offset are accepted and ignored if resent.
//
// Only erasable TypeScript syntax, so Node can run it without a build step.
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** Every Chunk except the final one must be a multiple of this (GCS). */
export const CHUNK_MULTIPLE = 256 * 1024;

export type RequestKind = 'chunk' | 'finalChunk' | 'statusQuery';

/**
 * A fault for one future request. Faults are queued per upload; each request
 * consumes the first queued fault whose `on` matches it.
 *
 * `on`: `'chunk'` (default) matches a Chunk or a final Chunk; `'finalChunk'`
 * and `'statusQuery'` match only those; `'any'` matches every request.
 */
export type Fault =
    /** Reply with `status`; nothing is committed. */
    | { type: 'status'; status: number; on?: FaultTarget }
    /**
     * Read the request, then close the connection without replying (a network
     * error). With `commit`, the bytes are committed first (a lost reply).
     */
    | { type: 'drop'; commit?: boolean; on?: FaultTarget }
    /**
     * Commit only the first `bytes` bytes of the Chunk's body and reply `308`
     * with that Committed Offset (GCS may persist less than was sent).
     */
    | { type: 'partialCommit'; bytes: number; on?: FaultTarget };

export type FaultTarget = 'chunk' | 'finalChunk' | 'statusQuery' | 'any';

export type UploadOptions = {
    /** Throttles how fast request bodies are read. Default: unlimited. */
    bytesPerSecond?: number;
    /** Queued faults, see `Fault`. */
    faults?: Fault[];
    /** Status for Upload Complete. Default `200`. */
    completeStatus?: 200 | 201;
    /** Every request is answered with this status (the URL expired). `false` undoes it. */
    expired?: number | false;
};

export type MockRequest = {
    kind: RequestKind;
    contentRange: string;
    /** Request headers, lower-cased. */
    headers: Record<string, string>;
    /** Body bytes received. */
    bodyLength: number;
    /**
     * The HTTP status replied; `'dropped'` when the connection closed without
     * a reply (a `drop` fault, or the client cut the request short);
     * `'pending'` while the request is still being read.
     */
    status: number | 'dropped' | 'pending';
    /** The fault applied to this request, if any. */
    fault?: Fault;
};

export type MockUpload = {
    readonly id: string;
    readonly url: string;
    /** Bytes `[0, committedOffset)` the server holds. */
    readonly bytes: Buffer;
    readonly committedOffset: number;
    /** The total size from the final Chunk; `null` until one arrives. */
    readonly total: number | null;
    readonly complete: boolean;
    /** Every request, in arrival order. */
    readonly requests: readonly MockRequest[];
};

export type MockResumableServer = {
    /** `http://<host>:<port>` */
    readonly origin: string;
    /** Creates a new resumable upload and returns its Upload URL. */
    createUpload(options?: UploadOptions): { id: string; url: string };
    /** Live view of an upload. Throws for an unknown id. */
    getUpload(id: string): MockUpload;
    /** Changes an upload's options; `faults` replaces its queued faults. */
    configure(id: string, options: UploadOptions): void;
    close(): Promise<void>;
};

export type ServerOptions = {
    /** Default `0` (any free port). */
    port?: number;
    /** Default `127.0.0.1`. */
    host?: string;
    /** Log each request to the console. */
    verbose?: boolean;
};

class Upload implements MockUpload {
    readonly id: string;
    readonly url: string;
    readonly requests: MockRequest[] = [];
    total: number | null = null;
    complete = false;
    faults: Fault[];
    bytesPerSecond: number | undefined;
    completeStatus: 200 | 201;
    expired: number | false;
    private data = Buffer.alloc(0);
    private length = 0;

    constructor(id: string, url: string, options: UploadOptions) {
        this.id = id;
        this.url = url;
        this.faults = [...(options.faults ?? [])];
        this.bytesPerSecond = options.bytesPerSecond;
        this.completeStatus = options.completeStatus ?? 200;
        this.expired = options.expired ?? false;
    }

    get bytes(): Buffer {
        return this.data.subarray(0, this.length);
    }

    get committedOffset(): number {
        return this.length;
    }

    configure(options: UploadOptions) {
        if (options.faults) this.faults = [...options.faults];
        if ('bytesPerSecond' in options)
            this.bytesPerSecond = options.bytesPerSecond;
        if (options.completeStatus)
            this.completeStatus = options.completeStatus;
        if (options.expired !== undefined) this.expired = options.expired;
    }

    append(chunk: Buffer) {
        if (this.length + chunk.length > this.data.length) {
            const grown = Buffer.alloc(
                Math.max(this.data.length * 2, this.length + chunk.length)
            );
            this.data.copy(grown, 0, 0, this.length);
            this.data = grown;
        }
        chunk.copy(this.data, this.length);
        this.length += chunk.length;
    }

    takeFault(kind: RequestKind): Fault | undefined {
        const index = this.faults.findIndex((fault) =>
            matches(fault.on ?? 'chunk', kind)
        );
        if (index < 0) return undefined;
        return this.faults.splice(index, 1)[0];
    }

    summary() {
        return {
            id: this.id,
            url: this.url,
            committedOffset: this.committedOffset,
            total: this.total,
            complete: this.complete,
            faults: this.faults,
            requests: this.requests,
        };
    }
}

function matches(target: FaultTarget, kind: RequestKind): boolean {
    if (target === 'any') return true;
    if (target === 'chunk') return kind !== 'statusQuery';
    return target === kind;
}

type ParsedRange =
    | { kind: 'statusQuery' }
    | {
          kind: 'chunk' | 'finalChunk';
          start: number;
          end: number;
          total: number | null;
      };

/** `null` for a malformed header. */
function parseContentRange(header: string | undefined): ParsedRange | null {
    if (header === undefined) return null;
    if (/^bytes \*\/(\*|\d+)$/.test(header)) return { kind: 'statusQuery' };
    const match = /^bytes (\d+)-(\d+)\/(\*|\d+)$/.exec(header);
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (end < start) return null;
    const total = match[3] === '*' ? null : Number(match[3]);
    return { kind: total === null ? 'chunk' : 'finalChunk', start, end, total };
}

function flattenHeaders(headers: http.IncomingHttpHeaders) {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
        if (value !== undefined)
            out[name] = Array.isArray(value) ? value.join(', ') : value;
    }
    return out;
}

/**
 * Reads the whole body, at most `bytesPerSecond` if set. Resolves `null` if
 * the client closed the connection first.
 */
function readBody(
    req: http.IncomingMessage,
    bytesPerSecond: number | undefined,
    timers: Set<NodeJS.Timeout>
): Promise<Buffer | null> {
    return new Promise((resolve) => {
        const parts: Buffer[] = [];
        let received = 0;
        const startedAt = Date.now();
        let done = false;
        const finish = (body: Buffer | null) => {
            if (done) return;
            done = true;
            resolve(body);
        };
        req.on('data', (part: Buffer) => {
            parts.push(part);
            received += part.length;
            if (!bytesPerSecond) return;
            const due = startedAt + (received / bytesPerSecond) * 1000;
            const wait = due - Date.now();
            if (wait > 1) {
                req.pause();
                const timer = setTimeout(() => {
                    timers.delete(timer);
                    req.resume();
                }, wait);
                timers.add(timer);
            }
        });
        req.on('end', () => finish(Buffer.concat(parts, received)));
        req.on('close', () => {
            if (!req.complete) finish(null);
        });
        req.on('error', () => finish(null));
    });
}

export async function startMockResumableServer(
    options: ServerOptions = {}
): Promise<MockResumableServer> {
    const { port = 0, host = '127.0.0.1', verbose = false } = options;
    const uploads = new Map<string, Upload>();
    const timers = new Set<NodeJS.Timeout>();
    let nextId = 1;
    let origin = '';
    let latest: Upload | null = null;

    const create = (uploadOptions: UploadOptions = {}, base = origin) => {
        const id = `u${nextId++}`;
        const upload = new Upload(id, `${base}/upload/${id}`, uploadOptions);
        uploads.set(id, upload);
        latest = upload;
        return upload;
    };

    const find = (id: string) => {
        const upload = id === 'latest' ? latest : uploads.get(id);
        if (!upload) throw new Error(`Unknown upload ${id}`);
        return upload;
    };

    const log = (...args: unknown[]) => {
        if (verbose) console.log(...args);
    };

    const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://mock');
        const uploadMatch = /^\/upload\/([^/]+)$/.exec(url.pathname);
        if (uploadMatch && req.method === 'PUT') {
            const upload = uploads.get(uploadMatch[1]!);
            if (!upload) return sendJson(res, 404, { error: 'Unknown upload' });
            handlePut(upload, req, res);
            return;
        }
        if (url.pathname.startsWith('/__control/')) {
            handleControl(req, res, url.pathname).catch((error: unknown) =>
                sendJson(res, 400, {
                    error:
                        error instanceof Error ? error.message : String(error),
                })
            );
            return;
        }
        sendJson(res, 404, { error: 'Not found' });
    });

    async function handlePut(
        upload: Upload,
        req: http.IncomingMessage,
        res: http.ServerResponse
    ) {
        const contentRange = req.headers['content-range'];
        const range = parseContentRange(contentRange);
        const entry: MockRequest = {
            kind: range?.kind ?? 'chunk',
            contentRange: contentRange ?? '',
            headers: flattenHeaders(req.headers),
            bodyLength: 0,
            status: 'pending',
        };
        upload.requests.push(entry);

        const body = await readBody(req, upload.bytesPerSecond, timers);
        if (body === null) {
            entry.status = 'dropped';
            log(upload.id, entry.contentRange, 'cut short by the client');
            return;
        }
        entry.bodyLength = body.length;

        const reply = (
            status: number,
            headers: Record<string, string> = {}
        ) => {
            entry.status = status;
            log(upload.id, entry.kind, entry.contentRange, '→', status);
            res.writeHead(status, headers);
            res.end();
        };

        if (upload.expired !== false) return reply(upload.expired);
        if (!range) return reply(400);
        if (range.kind !== 'statusQuery') {
            const length = range.end - range.start + 1;
            if (body.length !== length) return reply(400);
            if (range.kind === 'chunk' && length % CHUNK_MULTIPLE !== 0)
                return reply(400);
        } else if (body.length !== 0) {
            return reply(400);
        }

        const fault = upload.takeFault(range.kind);
        if (fault) entry.fault = fault;

        if (fault?.type === 'status') return reply(fault.status);

        // Commit what this request carries (a plain `drop` commits nothing).
        const commits = !(fault?.type === 'drop' && !fault.commit);
        if (commits && range.kind !== 'statusQuery' && !upload.complete) {
            if (range.total !== null) {
                if (range.total !== range.end + 1) return reply(400);
                upload.total = range.total;
            }
            const accepted =
                fault?.type === 'partialCommit'
                    ? Math.min(fault.bytes, body.length)
                    : body.length;
            const from = upload.committedOffset - range.start;
            // A Chunk that starts beyond the Committed Offset commits nothing.
            if (from >= 0 && accepted > from)
                upload.append(body.subarray(from, accepted));
            if (
                upload.total !== null &&
                upload.committedOffset === upload.total
            ) {
                upload.complete = true;
            }
        }

        if (fault?.type === 'drop') {
            entry.status = 'dropped';
            log(upload.id, entry.kind, entry.contentRange, '→ dropped');
            req.socket.destroy();
            return;
        }

        if (upload.complete) return reply(upload.completeStatus);
        const offset = upload.committedOffset;
        return reply(308, offset > 0 ? { Range: `bytes=0-${offset - 1}` } : {});
    }

    async function handleControl(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        pathname: string
    ) {
        // POST /__control/uploads → { id, url }. The body's upload options
        // (`faults`, `bytesPerSecond`, ...) are optional, so this also works
        // as an Upload URL backend: `POST { recordingId, metadata }`.
        if (pathname === '/__control/uploads' && req.method === 'POST') {
            const body = await readJson(req);
            const base = `http://${req.headers.host ?? origin.slice(7)}`;
            const upload = create(body as UploadOptions, base);
            log(`created ${upload.id} → ${upload.url}`);
            return sendJson(res, 200, { id: upload.id, url: upload.url });
        }
        if (pathname === '/__control/uploads' && req.method === 'GET') {
            return sendJson(
                res,
                200,
                [...uploads.values()].map((u) => u.summary())
            );
        }
        const match = /^\/__control\/uploads\/([^/]+)(\/configure)?$/.exec(
            pathname
        );
        if (match && req.method === 'GET' && !match[2]) {
            return sendJson(res, 200, find(match[1]!).summary());
        }
        if (match && req.method === 'POST' && match[2]) {
            const upload = find(match[1]!);
            upload.configure((await readJson(req)) as UploadOptions);
            return sendJson(res, 200, upload.summary());
        }
        sendJson(res, 404, { error: 'Not found' });
    }

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve());
    });
    const address = server.address() as AddressInfo;
    origin = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${address.port}`;

    return {
        origin,
        createUpload(uploadOptions) {
            const upload = create(uploadOptions);
            return { id: upload.id, url: upload.url };
        },
        getUpload: find,
        configure(id, uploadOptions) {
            find(id).configure(uploadOptions);
        },
        close() {
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
            return new Promise((resolve) => {
                server.close(() => resolve());
                server.closeAllConnections();
            });
        },
    };
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
    let raw = '';
    for await (const part of req) {
        raw += part;
        if (raw.length > 64 * 1024) throw new Error('Body too large');
    }
    return raw ? JSON.parse(raw) : {};
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}
