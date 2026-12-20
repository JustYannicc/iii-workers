# Device contracts

These are schemas and pure functions for evaluating device reports. Importing the package registers nothing. The examples and tests use synthetic devices.

## Relays

`describeRelay(roster, request)` checks a capability name against a deployment's inventory. One device namespace maps to one relay. Only the inventory can set its role and worker. A request contains just `namespace` and `function`. Additional fields, including commands, credentials and addresses, invalidate it.

| Role | Relay | Capabilities described as unbound |
| --- | --- | --- |
| Protected display | adb | `android::screenshot` |
| Phone fallback | adb | `android::screenshot`, `android::ui`, `android::install`, `android::shell` |
| Router | ssh | `ssh::exec` |

An unbound result identifies a dependency. It grants no permission, opens no connection and carries no instructions for a device. The display can provide connectivity for other machines. General controls, including installs and UI automation, could restart it or change that connectivity, so the contract refuses them. The inventory must come from a trusted source. A name alone cannot authenticate a device.

## Presence

Each device namespace has a `presence::status` read and a `presence::on-changed` event with the same complete snapshot. Times are Unix milliseconds. Unknown input times and unknown home network presence are null. A collector supplies one current snapshot per authenticated namespace and the connection state. It must discard delayed events from earlier connections and refresh snapshots independently of input.

The hub's `presence::where` read takes an empty object. `locate` evaluates the collector's observations with an explicit clock and policy. Only a connected source with a fresh snapshot and recent **human** input can win. Both age limits include their boundary. Home network presence and agent input never select a device. Invalid observations, duplicate namespaces, a missing policy or disabled sharing return `unknown` with no device. Two leading inputs within the ambiguity window return `ambiguous` with no device. Only `active` names a device.

`audioTarget` suggests `audio::play` in that exact namespace if it offers playback. It never substitutes another device, starts audio or moves a session. Device use is private. Restrict raw snapshots and events to the collector and decide whether the caller may receive a device name before evaluating presence. Keep payloads out of traces.
