# @thivatm/rn-camera example

A small app for manual end-to-end checks. It has two tabs:

- **Camera** shows a preview with record and stop, plus a flip button. Switching tabs unmounts the camera, which stops a Live Recording with reason `user`. The upload carries on.
- **Recordings** lists every Recording with its upload state, progress and errors. It has **Retry** (for failed uploads), **Delete**, and **Resume uploads**, which you need after an app relaunch.

## Upload URLs

The app never holds upload credentials. It asks a backend URL you set as `UPLOAD_URL_BACKEND` in `example/.env` (copy [`.env.example`](.env.example); it is gitignored). [`src/config.ts`](src/config.ts) reads it. The app sends `POST { recordingId, metadata }`, and the backend replies `{ url }` (optionally with `headers`).

Pick one:

- **Mock server (no account needed):** run `yarn mock-server` from the repo root and set `UPLOAD_URL_BACKEND=http://localhost:8787/__control/uploads` (Android emulator: `10.0.2.2:8787`). See [mock-server/README.md](../mock-server/README.md) for injecting faults.
- **Mux (real uploads):** run [mux-upload-server](https://github.com/thivatm/mux-upload-server). See [Testing with Mux](#testing-with-mux).
- **Your own backend:** point `UPLOAD_URL_BACKEND` at it, for example `http://<your machine>:3000/uploads`. It creates a resumable upload with your video service and returns its URL. Make the URL valid for longer than your longest recording plus its remaining upload time.

## Testing with Mux

[mux-upload-server](https://github.com/thivatm/mux-upload-server) is a small Node backend that creates [Mux direct uploads](https://docs.mux.com/guides/upload-files-directly). Mux's direct-upload URLs accept the GCS-style resumable protocol, so you can watch Recordings upload in real time and play them back in the Mux dashboard. Your Mux credentials stay on the server.

1. Clone and start it, next to this repo (it needs a Mux access token with Mux Video write access):

    ```sh
    git clone https://github.com/thivatm/mux-upload-server.git
    cd mux-upload-server
    cp .env.example .env    # MUX_TOKEN_ID, MUX_TOKEN_SECRET, API_KEY
    npm run dev             # listens on :3000
    ```

2. Point the app at it in `example/.env`:

    ```sh
    UPLOAD_URL_BACKEND=           # empty: localhost:3000 (iOS simulator) or 10.0.2.2:3000 (Android emulator)
    UPLOAD_URL_API_KEY=<the server's API_KEY>
    ```

    On a real phone, set `UPLOAD_URL_BACKEND` to `http://<your machine's LAN IP>:3000/uploads`, or to a tunnel or deployed URL such as `https://<your host>/uploads`.

3. Restart Metro with `yarn example start --reset-cache`, record, and watch the Recording on the **Recordings** tab. The asset appears in Mux once the upload completes. Its `passthrough` is the `recordingId`.

The server sets each upload URL to stay valid for 4 hours (`UPLOAD_TIMEOUT_SECONDS`). It must outlast your longest recording plus the upload left after it stops; see the server's README for its other settings and for deploying it.

## Running

From the repo root:

```sh
yarn
yarn example start          # Metro

yarn example android
# iOS
cd example && bundle install && bundle exec pod install --project-directory=ios && cd ..
yarn example ios
```

Recording needs a real camera. Simulators and emulators can build and run the app, but they may report `cameraUnavailable`.
