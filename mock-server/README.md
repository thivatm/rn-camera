# Mock resumable server

A local stand-in for a GCS-style resumable Upload URL (spec §5.1), with fault injection. The Jest suites use it in-process; you can also run it for the example app, with no video service account.

Needs Node 22.18+: `cli.mjs` imports `server.ts` directly with Node's built-in type stripping.

## Run it

```sh
yarn mock-server                    # http://127.0.0.1:8787
yarn mock-server --host 0.0.0.0     # reachable from a phone on your LAN
yarn mock-server --port 9000 --quiet
```

To use it from the example app, set this in `example/.env`, then restart Metro with `--reset-cache`:

```sh
UPLOAD_URL_BACKEND=http://localhost:8787/__control/uploads    # iOS simulator
UPLOAD_URL_BACKEND=http://10.0.2.2:8787/__control/uploads     # Android emulator
```

On a real phone, start it with `--host 0.0.0.0` and use your machine's LAN IP. The Upload URLs it returns use whatever host the app called it on.

## Protocol

| Request (`PUT /upload/<id>`)                    | Reply                                                                       |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| Chunk: `Content-Range: bytes S-E/*`             | `308` with `Range: bytes=0-N`                                               |
| Final Chunk: `Content-Range: bytes S-E/TOTAL`   | `200` (or `201`) once every byte is in, else `308`                          |
| Status query: empty, `Content-Range: bytes */*` | `308` with `Range` (none when nothing is committed), or `200` once complete |

- Bytes below the Committed Offset are accepted and ignored. A Chunk that starts beyond it commits nothing.
- `400` for a malformed `Content-Range`, a body that doesn't match it, or a non-final Chunk that isn't a multiple of 256 KiB.

## Control endpoints

| Endpoint                                 | Does                                                                                                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /__control/uploads`                | Creates an upload and replies `{ id, url }`. The body may hold upload options (below); anything else is ignored, so it doubles as an Upload URL backend. |
| `GET /__control/uploads`                 | Every upload: Committed Offset, total, `complete`, queued faults and the request log.                                                                    |
| `GET /__control/uploads/<id>`            | One upload. `<id>` can be `latest`.                                                                                                                      |
| `POST /__control/uploads/<id>/configure` | Changes an upload's options. `faults` replaces its queued faults. `<id>` can be `latest`.                                                                |

Upload options:

| Option           | Meaning                                                                |
| ---------------- | ---------------------------------------------------------------------- |
| `faults`         | Queued faults, see below.                                              |
| `bytesPerSecond` | Reads request bodies at most this fast.                                |
| `completeStatus` | `200` (default) or `201` for Upload Complete.                          |
| `expired`        | Answers every request with this status, e.g. `410`. `false` undoes it. |

## Faults

Each request uses up the first queued fault whose `on` matches it. `on` is `chunk` (the default: a Chunk or a final Chunk), `finalChunk`, `statusQuery` or `any`.

| Fault                                     | Effect                                                           |
| ----------------------------------------- | ---------------------------------------------------------------- |
| `{ "type": "status", "status": 503 }`     | Replies with that status and commits nothing.                    |
| `{ "type": "drop" }`                      | Reads the request, then closes the connection without replying.  |
| `{ "type": "drop", "commit": true }`      | The same, but commits the bytes first (a lost reply).            |
| `{ "type": "partialCommit", "bytes": N }` | Commits only the first `N` bytes of the Chunk and replies `308`. |

For example, while the example app is uploading:

```sh
# The next Chunk gets a 503, and the status query after it a dropped connection
curl -X POST localhost:8787/__control/uploads/latest/configure \
  -d '{"faults":[{"type":"status","status":503},{"type":"drop","on":"statusQuery"}]}'

# The Upload URL expires: the upload fails with urlRejected
curl -X POST localhost:8787/__control/uploads/latest/configure -d '{"expired":410}'

# Slow it down to watch progress
curl -X POST localhost:8787/__control/uploads/latest/configure -d '{"bytesPerSecond":262144}'
```

## In tests

```ts
import { startMockResumableServer } from '../../../mock-server/server';

const server = await startMockResumableServer();
const { id, url } = server.createUpload({ faults: [{ type: 'drop' }] });
// ... upload to `url` ...
server.getUpload(id); // { bytes, committedOffset, total, complete, requests }
await server.close();
```

Each entry in `requests` has `kind`, `contentRange`, `headers`, `bodyLength`, `status` (`'dropped'` when no reply was sent) and `fault`, if one was applied.
