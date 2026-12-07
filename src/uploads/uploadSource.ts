import type { UploadTarget, UploadUrlProvider } from '../types';

/** The upload fields of `StartRecordingOptions` / `startUpload` / `retryUpload`. */
export type UploadSourceFields = {
    uploadUrlProvider?: UploadUrlProvider;
    uploadUrl?: string | UploadTarget;
};

/**
 * The Upload URL Provider for `fields`: the given provider, or one that returns
 * the given Upload URL. `null` when neither is set. Throws when both are set or
 * the URL is empty.
 */
export function toUploadUrlProvider(
    fields: UploadSourceFields
): UploadUrlProvider | null {
    const { uploadUrlProvider, uploadUrl } = fields;
    if (uploadUrlProvider && uploadUrl !== undefined) {
        throw new Error('Pass uploadUrlProvider or uploadUrl, not both');
    }
    if (uploadUrlProvider) return uploadUrlProvider;
    if (uploadUrl === undefined) return null;
    const target: UploadTarget =
        typeof uploadUrl === 'string' ? { url: uploadUrl } : uploadUrl;
    if (typeof target.url !== 'string' || target.url.length === 0) {
        throw new Error('uploadUrl is empty');
    }
    return async () => target;
}
