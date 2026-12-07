# Record to fragmented MP4

A standard MP4 writer (AVAssetWriter, MediaMuxer) seeks back and rewrites earlier bytes (mdat size, moov) when recording finishes, so streaming the growing file would upload a corrupt video. We record fragmented MP4, which is append-only: iOS 14+ AVAssetWriter with the `mpeg4AppleHLS` profile emits segments via delegate; Android uses Media3's fragmented MP4 muxer.

## Considered Options

- MPEG-TS: append-only too, but more overhead and a weaker modern tooling story.
- Plain MP4 uploaded after stop: defeats the purpose of the library.

## Consequences

Mux's docs do not state that it ingests fragmented MP4, but this was verified on 2026-11-11 (ticket 01 spike): Mux accepts fragmented MP4 from AVAssetWriter `mpeg4AppleHLS` and from Media3 `FragmentedMp4Muxer`, in H.264 and HEVC, uploaded in `/*` Chunks; every asset played back fully. The segment-delegate API needs iOS 14; the library's minimum is iOS 15.1 because React Native 0.88 requires it (decided 2026-11-11).
