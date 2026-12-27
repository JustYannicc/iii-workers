# Device contracts

These are schemas and pure functions for describing devices and evaluating their reports. Importing the package registers nothing. The examples and tests use synthetic devices.

## What a device can do

A device is a namespace on the engine. What it can do is what it registers there, under the ids iii's own workers use, so a call to a device is an ordinary call with a `namespace`: `shell::exec` in namespace `attic` runs on the attic server. Whoever registers the functions is the device's way in: iii's `system`, `ide` and `computer` workers, or an app. Callers can't tell and needn't.

| Ability | A device has it with | Also offered, where registered |
| --- | --- | --- |
| `load` | `system::snapshot` | `system::history`, `disks`, `gpus`, `interfaces`, `sensors`, `volumes` |
| `files` | `coder::list-folder`, `coder::read-file`, `coder::create-file` | the other `coder::*` file functions, `shell::fs::*` |
| `run` | `shell::exec` | `shell::exec_bg`, `status`, `list`, `kill`, `on-job-finished` |
| `screen` | `computer::sessions::start` and `stop`, `computer::screenshot`, `computer::act` | `computer::sessions::list`, `displays`, `find`, `observe` |

- **`registersFor(abilities)`** answers the exact ids a device with these abilities may register. Give that list to whatever admits its registrations, so that a device never offers more than the person switched on. It leaves out what changes a worker's settings, serves its pages, keeps a chat's history or needs calls of the device's own, such as `shell::fs::read`.
- **`describeDevices(entries, { functions, workers })`** turns the person's list and the rows of `engine::functions::list` and `engine::workers::list` into what each device offers right now. An ability counts only when every function it needs is there. A device without a connected worker is `away` and offers nothing. A namespace that isn't on the list isn't reported, whatever it registers.

A description grants nothing. Whether a caller may run a command on a device is decided where every call is decided.

## Relays

`describeRelay(roster, request)` checks a capability name against a deployment's inventory. One device namespace maps to one relay. Only the inventory can set its role and worker. A request contains just `namespace` and `function`. Additional fields, including commands, credentials and addresses, invalidate it.

| Role | Relay | Capabilities described as unbound |
| --- | --- | --- |
| Protected display | adb | `android::screenshot` |
| Phone fallback | adb | `android::screenshot`, `android::ui`, `android::install`, `android::shell` |
| Router | ssh | `ssh::exec` |

An unbound result identifies a dependency. It grants no permission, opens no connection and carries no instructions for a device. A protected display provides connectivity for other machines. General controls, including installs and UI automation, could restart it or change that connectivity, so the contract refuses them. The inventory must come from a trusted source. A name alone cannot authenticate a device.

## Presence

Each device namespace has a `presence::status` read. Its `presence::on-changed` event carries only `event_id`, formed from the device namespace and its increasing revision, e.g. `desk/12`. Keep the revision across restarts. An authorized collector checks that the namespace matches the authenticated source, deduplicates by `event_id` and reads the latest snapshot. Times are Unix milliseconds. Unknown input times and unknown home network presence are null. A collector supplies one current snapshot per authenticated namespace and the connection state. It must discard delayed events from earlier connections and refresh snapshots independently of input.

The hub's `presence::where` read takes an empty object. `locate` evaluates the collector's observations with an explicit clock and policy. Only a connected source with a fresh snapshot and recent **human** input can win. Both age limits include their boundary. Home network presence and agent input never select a device. Invalid observations, duplicate namespaces, a missing policy or disabled sharing return `unknown` with no device. Two leading inputs within the ambiguity window return `ambiguous` with no device. Only `active` names a device.

`audioTarget` suggests `audio::play` in that exact namespace if it offers playback. It never substitutes another device, starts audio or moves a session. Device use is private. Restrict raw snapshots and events to the collector and decide whether the caller may receive a device name before evaluating presence. Keep payloads out of traces.

## Playback sessions

`beginSession` takes the first confirmed start of a play. `openSession` reads its snapshot without changing the revision or target. A controller can therefore open on a phone while playback stays on a display. A target names a device, web player or speaker and optionally a room. A controller can be a different device.

`applyEvent` takes a current snapshot and an observation of a completed action. Every observation carries the original session and edition, the target before the action, the controller, an event id, the base revision, the event time and the measured position in milliseconds. The player's position is in recording time at normal speed, independent of the playback rate. Neither a timer nor the absence of service events proves playback.

- Play and pause set the playing state. Seek can move backwards. Rate changes preserve the measured position.
- Transfer moves the same play to the destination and preserves pause. Starting on a destination moves the play there and plays it. A seek or move clears the previous buffer.
- Progress reports can replace the current buffer. A buffer covers `[origin_ms, end_ms)` on this recording. `bufferRange` translates a fully covered interval to offsets in that buffer, identified by its own SHA-256 digest. It never trims an incomplete interval or scales it by playback speed.

Only `accepted` advances the revision. `retain` returns the original local observation separately alongside the unchanged current snapshot, including when a stale client reports a later wall clock time. `invalid` means the observation or snapshot failed to decode. These functions store nothing. A session owner must authenticate observations, atomically compare and advance revisions, deduplicate event ids, and keep unmerged offline events and their referenced bytes before acknowledging them.

Watching owns the item and history. Use a stable play key across transfers. The source id identifies an item within a service and account. An exact recording also needs its digest, independent of a feed link or a buffer digest. If that identity is unavailable, this contract cannot bind a clip. Only accepted revisions can contribute progress to history. Its whole-second position cannot recover an exact clip range. How the play began (`origin`) does not establish the person's intent.
