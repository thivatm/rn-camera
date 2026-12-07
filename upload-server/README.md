# upload-server

A small Node server that creates Upload URLs for the rn-camera example app. It uses [Mux direct uploads](https://docs.mux.com/guides/upload-files-directly), but any service that hands out GCS-style resumable upload URLs would work the same way. The app asks it for an upload URL, then uploads the video straight to Mux. Your Mux credentials stay on this server.

No dependencies. Needs Node 20.6 or later.

## API

### `POST /uploads`

Request (JSON):

```json
{ "recordingId": "abc123", "metadata": { "any": "thing" } }
```

Headers: `Content-Type: application/json`, plus `x-api-key: <API_KEY>` when `API_KEY` is set.

Reply `200`:

```json
{ "url": "https://storage.googleapis.com/video-storage-..." }
```

The `recordingId` is stored as the Mux asset's `passthrough`, so you can match assets back to Recordings.

Errors: `400` (no `recordingId` or bad JSON), `401` (wrong or missing API key), `502` (Mux refused).

### `GET /health`

Replies `{ "ok": true }`. Use it for your host's health check.

## Run locally

```sh
cp upload-server/.env.example upload-server/.env   # then fill in your Mux token and an API key
yarn upload-server                                 # from the repo root; listens on :3000
```

Or from this directory: `npm run dev`.

Test it:

```sh
curl -X POST http://localhost:3000/uploads \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: <your API_KEY>' \
  -d '{"recordingId":"test-1"}'
```

## Configuration

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `MUX_TOKEN_ID` | yes | | Mux access token ID (Mux Video write access). |
| `MUX_TOKEN_SECRET` | yes | | Mux access token secret. |
| `API_KEY` | strongly recommended | | Shared secret the app sends in `x-api-key`. Without it, anyone who finds the URL can create uploads on your account. |
| `PORT` | no | `3000` | Most hosts set this for you. |
| `UPLOAD_TIMEOUT_SECONDS` | no | `14400` (4 h) | How long each upload URL stays valid. It must outlast your longest recording plus the time to upload what's left after it stops. |
| `CORS_ORIGIN` | no | `*` | Passed to Mux. Only matters for browser uploads. |
| `PLAYBACK_POLICY` | no | `public` | `public` or `signed`. |

## Deploy

Set the environment variables above in your host's dashboard, never in the repo.

- **Render / Railway / Fly.io / Heroku-style hosts:** start command `npm start`. They set `PORT`.
- **Docker** (Cloud Run, ECS, any VPS):

  ```sh
  docker build -t rn-camera-upload-server upload-server
  docker run -p 3000:3000 --env-file upload-server/.env rn-camera-upload-server
  ```

Use HTTPS in production. Most hosts give it to you automatically.

## Point the app at it

In the example app, set `UPLOAD_URL_BACKEND` in `example/.env` to `https://<your host>/uploads` (copy `example/.env.example` first). If you set `API_KEY`, put the same value in `UPLOAD_URL_API_KEY` there; the app sends it as the `x-api-key` header. `.env` files are gitignored.

An API key shipped inside an app can be extracted, so treat it as a speed bump, not real security. For production, put this behind your own user authentication, for example by checking your app's session token here instead.
