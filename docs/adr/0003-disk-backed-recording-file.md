# The on-device Recording File is the source of truth for upload

Encoded fragments are appended to a local file and the uploader reads Chunks from that file, rather than piping bytes from encoder to network in memory. This decouples recording from network speed (recording never throttles or drops quality), makes crash/relaunch resume possible, and leaves the Host App a full local copy. The cost is disk I/O and storage for the duration of the recording.
