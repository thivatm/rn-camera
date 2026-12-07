import type { UploadTarget, UploadUrlProvider } from '@thivatm/rn-camera';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * An `UploadUrlProvider` that asks the developer's own backend for an Upload
 * URL. The backend creates a resumable upload with your video service and
 * replies `{ url }`; the app never holds upload credentials.
 *
 * Request: `POST <backendUrl>` with JSON `{ recordingId, metadata }`, plus an
 * `x-api-key` header when `apiKey` is set.
 */
export function createUploadUrlProvider(
    backendUrl: string,
    { apiKey, fetchImpl = fetch }: { apiKey?: string; fetchImpl?: Fetch } = {}
): UploadUrlProvider {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
    };
    if (apiKey) headers['x-api-key'] = apiKey;

    return async ({ recordingId, metadata }) => {
        const response = await fetchImpl(backendUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({ recordingId, metadata }),
        });
        if (!response.ok) {
            throw new Error(
                `Upload URL backend replied HTTP ${response.status}`
            );
        }
        const body: Partial<UploadTarget> = await response.json();
        if (typeof body.url !== 'string' || body.url.length === 0) {
            throw new Error('Upload URL backend reply has no "url"');
        }
        return body.headers
            ? { url: body.url, headers: body.headers }
            : { url: body.url };
    };
}
