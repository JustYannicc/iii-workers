# unix-peer

Verify both ends of a Linux Unix-domain stream before handing the connection to an application. Bundle this workspace package into both programs. It has no runtime npm dependencies.

## Configuration

Use separate dedicated non-root UIDs, the same dedicated primary GID and no other groups. Reserve those identities for the two processes. Both containers must use the same UID mapping. The server owns the socket directory (0710) and socket (0660). Give the client a read-only mount and the server a writable one at the same absolute path, with trusted parent directories. Keep other processes off the mount. Refuse a stale entry at startup. The [Compose example](../../examples/pool-runtime/managed) uses a fresh private volume.

Give each process trusted `PeerOptions` with the socket `path`, its own `localUid`, the other process's `expectUid` and their common `expectGid`. Use numeric IDs. The package reads no environment variables.

1. Call `requirePeerSupport()` before binding, registering or serving in managed mode. It throws unless the fixed `/usr/bin/python3` with its standard library can read Linux `SO_PEERCRED` on a socket pair. Keep the interpreter and its dependencies immutable. Run no probe for personal mode.
2. On the server use `pauseOnConnect: true` and handle socket errors. Await `verifyPeer(socket, options)` before reading, writing or attaching an application parser. Failure destroys the socket and returns false. The exported `AcceptPeer` type describes a function with the options already bound.
3. On the client await `connectManaged(options)`. Failure rejects. Use the returned paused socket once. Attach the client's error handler before use. Never reconnect by pathname, retry a failed handoff or fall back to unverified traffic.

Each side passes the same connected socket as descriptor 3 to a short-lived interpreter with fixed arguments, an empty environment and no shell. Configuration travels over standard input. Only a successful exit and the exact success message permit use. The connection attempt and each helper have separate two-second timeouts. Bound concurrency in the applications.

## Limits

A match establishes connection identity and layout only. The kernel reports credentials at connection or listen time. It cannot authenticate application code, distinguish generations sharing a UID or prevent a trusted peer from passing on the descriptor. It provides no proof for the Access TCP connection or database isolation. Require independent service authentication, fencing and database grants. No check can guarantee a peer stays connected after verification.
