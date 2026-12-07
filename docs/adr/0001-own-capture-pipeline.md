# The library owns the camera capture pipeline

We own capture, preview and encoding natively (AVFoundation on iOS, CameraX/Camera2 + MediaCodec on Android) instead of building on `react-native-vision-camera` or similar. Existing camera libraries record straight to a standard MP4 file internally, so we could not control the container or observe encoded bytes as they are produced without forking them or double-encoding frames.

## Consequences

We carry the full maintenance cost of a camera stack (permissions, device quirks, orientation, audio). Integrating with VisionCamera later would require it to expose an encoded-output hook.
