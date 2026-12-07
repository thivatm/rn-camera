/**
 * @jest-environment node
 */
// Where a Recording uploads to: an Upload URL Provider, an Upload URL given
// directly, or neither (saved on the device only until `startUpload`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    startMockResumableServer,
    type MockResumableServer,
} from '../../../mock-server/server';
import {
    createNodePlatform,
    createNodeTransport,
} from '../../engine/__fixtures__/nodeTransport';
import type { StartRecordingOptions, UploadTarget } from '../../types';
import { createRecordingUploads } from '../RecordingUploadsManager';
import { toUploadUrlProvider } from '../uploadSource';

jest.setTimeout(60_000);
const DEADLINE_MS = 45_000;
const MIB = 1024 * 1024;

const nextTurn = () => new Promise((r) => setTimeout(r, 1));
async function until(condition: () => boolean | Promise<boolean>) {
    const deadline = Date.now() + DEADLINE_MS;
    while (!(await condition()) && Date.now() < deadline) await nextTurn();
    expect(await condition()).toBe(true);
}
/** Lets a wrong implementation send what it should not. */
const quietPeriod = () => new Promise((r) => setTimeout(r, 100));

function bytes(length: number, seed: number) {
    const buf = Buffer.alloc(length);
    for (let i = 0; i < length; i++) buf[i] = (i * 7 + seed) % 251;
    return buf;
}

let server: MockResumableServer;
let dir: string;
beforeEach(async () => {
    server = await startMockResumableServer();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-camera-source-'));
});
afterEach(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

function setup(kv = new Map<string, string>()) {
    const platform = createNodePlatform(undefined, kv);
    const uploads = createRecordingUploads({
        transport: createNodeTransport(),
        platform,
    });
    const log: string[] = [];
    uploads.addListener('uploadStateChange', (e) =>
        log.push(`${e.recordingId}:${e.state}`)
    );
    const recording = async (id: string) =>
        (await uploads.getRecordings()).find((r) => r.id === id)!;
    return { uploads, platform, kv, log, recording };
}

type Setup = ReturnType<typeof setup>;

function file(name: string, size: number) {
    const filePath = path.join(dir, `${name}.mp4`);
    const content = bytes(size, name.length);
    fs.writeFileSync(filePath, content);
    return { filePath, content };
}

function record(
    s: Setup,
    name: string,
    f: ReturnType<typeof file>,
    options: StartRecordingOptions,
    { stop = true } = {}
) {
    s.uploads.registerLiveRecording({
        recordingId: name,
        filePath: f.filePath,
        options,
    });
    s.uploads.reportFileGrowth(name, f.content.length);
    if (stop) {
        s.uploads.reportRecordingStopped(name, {
            finalSize: f.content.length,
            reason: 'user',
        });
    }
}

describe('toUploadUrlProvider', () => {
    test('turns an Upload URL into a provider that returns it', async () => {
        const fromString = toUploadUrlProvider({ uploadUrl: 'https://u/1' });
        await expect(fromString!({ recordingId: 'r' })).resolves.toEqual({
            url: 'https://u/1',
        });
        const target: UploadTarget = {
            url: 'https://u/2',
            headers: { a: 'b' },
        };
        const fromTarget = toUploadUrlProvider({ uploadUrl: target });
        await expect(fromTarget!({ recordingId: 'r' })).resolves.toEqual(
            target
        );
    });

    test('returns the provider as is, and null for neither', () => {
        const provider = async () => ({ url: 'https://u' });
        expect(toUploadUrlProvider({ uploadUrlProvider: provider })).toBe(
            provider
        );
        expect(toUploadUrlProvider({})).toBeNull();
    });

    test('throws for both, or an empty URL', () => {
        expect(() =>
            toUploadUrlProvider({
                uploadUrl: 'https://u',
                uploadUrlProvider: async () => ({ url: 'https://u' }),
            })
        ).toThrow(/not both/);
        expect(() => toUploadUrlProvider({ uploadUrl: '' })).toThrow(/empty/);
    });
});

describe('uploadUrl', () => {
    test('a string uploads the Recording to that URL', async () => {
        const s = setup();
        const f = file('a', 3 * MIB);
        const upload = server.createUpload();
        record(s, 'a', f, { uploadUrl: upload.url });

        await until(() => s.log.includes('a:completed'));
        expect(server.getUpload(upload.id).bytes.equals(f.content)).toBe(true);
    });

    test('{ url, headers } sends the headers on every Chunk request', async () => {
        const s = setup();
        const f = file('a', 3 * MIB);
        const upload = server.createUpload();
        record(s, 'a', f, {
            uploadUrl: { url: upload.url, headers: { 'x-token': 'abc' } },
        });

        await until(() => s.log.includes('a:completed'));
        const { requests } = server.getUpload(upload.id);
        expect(requests.length).toBeGreaterThan(0);
        for (const r of requests) expect(r.headers['x-token']).toBe('abc');
    });

    test('retryUpload takes a fresh uploadUrl', async () => {
        const s = setup();
        const f = file('a', 1000);
        const gone = server.createUpload({ expired: 410 });
        record(s, 'a', f, { uploadUrl: gone.url });
        await until(() => s.log.includes('a:failed'));

        const fresh = server.createUpload();
        await s.uploads.retryUpload('a', { uploadUrl: fresh.url });
        await until(() => s.log.includes('a:completed'));
        expect(server.getUpload(fresh.id).bytes.equals(f.content)).toBe(true);
    });
});

describe('saved on the device only', () => {
    test('a Recording started with neither is notUploaded and sends nothing', async () => {
        const s = setup();
        const f = file('local', 1000);
        record(s, 'local', f, {});
        await quietPeriod();

        expect(await s.recording('local')).toMatchObject({
            uploadState: 'notUploaded',
            isLive: false,
            filePath: f.filePath,
            committedOffset: 0,
        });
        expect(s.log).toEqual([]);
    });

    test('startUpload uploads a Finished Recording, and keeps a file it must keep', async () => {
        const s = setup();
        const f = file('local', 3 * MIB);
        record(s, 'local', f, { keepRecordingFile: true });
        const upload = server.createUpload();

        await s.uploads.startUpload('local', { uploadUrl: upload.url });
        await until(() => s.log.includes('local:completed'));
        expect(server.getUpload(upload.id).bytes.equals(f.content)).toBe(true);
        expect(s.log).toEqual([
            'local:waitingForUrl',
            'local:uploading',
            'local:finalizing',
            'local:completed',
        ]);
        expect(fs.existsSync(f.filePath)).toBe(true);
    });

    test('keepRecordingFile: false deletes the file only after startUpload completes', async () => {
        const s = setup();
        const f = file('local', 1000);
        record(s, 'local', f, { keepRecordingFile: false });
        await quietPeriod();
        expect(fs.existsSync(f.filePath)).toBe(true);

        const upload = server.createUpload();
        await s.uploads.startUpload('local', {
            uploadUrlProvider: async () => ({ url: upload.url }),
        });
        await until(async () => (await s.recording('local')).filePath === null);
        expect(fs.existsSync(f.filePath)).toBe(false);
    });

    test('startUpload on the Live Recording uploads as it grows', async () => {
        const s = setup();
        const f = file('live', 3 * MIB);
        record(s, 'live', f, {}, { stop: false });
        const upload = server.createUpload();

        await s.uploads.startUpload('live', { uploadUrl: upload.url });
        await until(() => server.getUpload(upload.id).committedOffset > 0);
        s.uploads.reportRecordingStopped('live', {
            finalSize: f.content.length,
            reason: 'user',
        });
        await until(() => s.log.includes('live:completed'));
        expect(server.getUpload(upload.id).bytes.equals(f.content)).toBe(true);
    });

    test('a Live Recording saved on the device does not hold back the Upload Queue', async () => {
        const s = setup();
        const queued = file('queued', 1000);
        const upload = server.createUpload();
        record(s, 'queued', queued, { uploadUrl: upload.url });
        record(s, 'live', file('live', 1000), {}, { stop: false });

        await until(() => s.log.includes('queued:completed'));
        expect((await s.recording('live')).isLive).toBe(true);
    });

    test('stays notUploaded across a relaunch, and can be uploaded then', async () => {
        const first = setup();
        const f = file('local', 1000);
        record(first, 'local', f, {});
        await until(
            () =>
                JSON.parse(
                    first.kv.get('rnCamera.uploads.recording.local') ?? '{}'
                ).isLive === false
        );

        const s = setup(new Map(first.kv));
        await s.uploads.resumeUploads();
        expect((await s.recording('local')).uploadState).toBe('notUploaded');

        const upload = server.createUpload();
        await s.uploads.startUpload('local', { uploadUrl: upload.url });
        await until(() => s.log.includes('local:completed'));
    });

    test('startUpload is a no-op once uploading, and rejects without a source', async () => {
        const s = setup();
        const upload = server.createUpload();
        record(s, 'a', file('a', 1000), { uploadUrl: upload.url });
        await until(() => s.log.includes('a:completed'));

        await s.uploads.startUpload('a', { uploadUrl: 'https://other' });
        expect((await s.recording('a')).uploadState).toBe('completed');
        await expect(s.uploads.startUpload('a', {} as never)).rejects.toThrow(
            /uploadUrlProvider or uploadUrl/
        );
        await expect(
            s.uploads.startUpload('missing', { uploadUrl: 'https://u' })
        ).rejects.toThrow(/Unknown/);
    });
});
