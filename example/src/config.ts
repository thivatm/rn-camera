import {
    UPLOAD_URL_API_KEY,
    UPLOAD_URL_BACKEND as BACKEND_FROM_ENV,
} from '@env';
import { Platform } from 'react-native';
import { createUploadUrlProvider } from './uploadUrlProvider';

/**
 * The URL of your backend that creates an Upload URL. It receives
 * `POST { recordingId, metadata }` and replies `{ url }` (plus optional
 * `headers`).
 *
 * Set it in `example/.env` (copy `.env.example`). Without it, the app uses
 * port 3000 of this machine, where mux-upload-server
 * (https://github.com/thivatm/mux-upload-server) listens by default:
 * Android emulators reach the host machine at 10.0.2.2. On a real device use
 * your machine's LAN address or a deployed backend.
 */
export const UPLOAD_URL_BACKEND =
    BACKEND_FROM_ENV ||
    Platform.select({
        android: 'http://10.0.2.2:3000/uploads',
        default: 'http://localhost:3000/uploads',
    });

/**
 * Sent as the `x-api-key` header when set in `example/.env`. Must match the
 * backend's `API_KEY`. Anything bundled into an app can be extracted,
 * so this is a speed bump, not real security.
 */
export const uploadUrlProvider = createUploadUrlProvider(UPLOAD_URL_BACKEND, {
    apiKey: UPLOAD_URL_API_KEY || undefined,
});
