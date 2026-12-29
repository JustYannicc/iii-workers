# home-assistant

Home Assistant as a backend of the [`smart-home`](https://github.com/JustYannicc/iii-workers/tree/main/workers/smart-home) layer. It keeps one WebSocket connection to a Home Assistant instance open and serves the layer's provider operations under `home-assistant::home::…`: areas, devices, states, actions, what an action would reach, running it, history, camera pictures, and searching and browsing media. It reports state changes received while connected to the layer, which raises `smart-home::on-change`. Ids are Home Assistant's own (`light.ceiling`, a device id, `kitchen`); the layer writes them as `home-assistant:light.ceiling`. The layer holds every rule about what may run without a person; this worker only reports what is there.

## Install

```sh
iii call compose::add worker=home-assistant worker=smart-home worker=connect
```

It needs a Home Assistant that answers the WebSocket command `extract_from_target` (Home Assistant 2026.12 does), served over HTTPS at an address Connect takes as a site (a public host name, or a device of Connect's own tailnet with a port), and [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), which keeps its address and token.

Connect lets a service's own worker read its key only when whoever runs the engine names the service, so set `CONNECT_OWNER_READS=home-assistant` in the environment of the `connect` worker (add it to the ids already there). Without it, Connect refuses the description this worker registers, and the worker stays at `needs_connect_account`.

`smart-home` takes only the backends its machine names, so set `HOME_BACKENDS=home-assistant` in the environment of the `smart-home` worker (add it to the names already there, comma-separated).

## Quickstart

```sh
iii call smart-home::backends::list
# { "backends": [ { "backend": "home-assistant", "connected": false, "usable": false, "contract": 2, "version": null, "entities": 0, "reason": "needs_connect_account: …" } ], "contract": 2 }
```

Until a person links Home Assistant on Connect's Accounts page, every call fails with `BackendFailed` and code `needs_connect_account`, and `smart-home::backends::list` shows that code. Once linked, the worker connects within a minute, without a restart. Agents and other workers call `smart-home::…`, and the layer finds this worker by its function ids:

```sh
iii call smart-home::states::list --json '{"kind":"light"}'
# { "states": [ { "entity": "home-assistant:light.ceiling", "state": "off", "area": "home-assistant:kitchen", … } ], "next_cursor": null, "problems": [] }
```

## Configuration

Compose uses `default-home-assistant` in its `default` namespace, or `<namespace>-home-assistant` in another namespace, unless `config_name` is set. Outside Compose, the id defaults to `home-assistant`. A new `timeoutSeconds` reconnects at once.

| Setting | Default | What it does |
| --- | --- | --- |
| `timeoutSeconds` | `10` | How long a call waits for the connection and for an answer |

Where Home Assistant is, and its token, are not settings: anyone who can change a setting could otherwise send the token to another host.

### Connecting

Home Assistant is a service in Connect (`src/service.ts`): a key at each account's own address, whose key this worker reads itself (`auth.read_by: "owner"`), because Connect carries HTTP requests and Home Assistant's API here is a WebSocket that stays open.

- **A person links it** on Connect's Accounts page: the Home Assistant address (HTTPS) and a long-lived access token, made in Home Assistant under the profile's Security tab. Connect tests the token once with `GET /api/config` and names the account after the home's `location_name`. Make the token as an administrator: Home Assistant refuses anyone else backups, add-ons and every change to areas, devices and entities. It has the rights of its user and lasts ten years.
- **Connect keeps the token** like every other key: in the secret store, Connect its only reader, the account holding only its `secret://` reference. The Accounts page says on the account that its key is read by its own worker, home-assistant, and by no other.
- **This worker reads it** at every connection with `auth::get_token { provider: "home-assistant" }`. Connect answers the service's owner alone, by the engine's name for the caller, with the account's origin and key, and every other caller `null`; agents are denied `auth::get_token`. An address that no longer fits Connect's site rules answers `null` too. The worker opens `wss://<origin>/api/websocket` with the token and keeps neither past the connection: not in a setting, not on a wide event, not in a failure, and its payloads stay out of the engine's traces.
- **Until then**, and while Connect answers no account, every call fails with `BackendFailed` code `needs_connect_account`, and the worker asks Connect again from once a second up to once a minute, so an account linked later, or a token changed in the store, is used without a restart.

The worker connects to one Home Assistant. An engine runs one worker per name, so an engine reaches one Home Assistant; a second home needs its own engine.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing.

Every function is a provider operation of the home layer, marked internal; agents are denied them and call `smart-home::…` instead.

| Function | Does |
| --- | --- |
| `home-assistant::home::info` | Whether it is connected, Home Assistant's version, the number of entities, and the provider contract it serves; never fails for being disconnected |
| `home-assistant::home::areas::list` | Floors and areas |
| `home-assistant::home::devices::list` | Devices with their entities, area (a part of a device in its parent's) and parent, a page at a time |
| `home-assistant::home::states::list` | Current states, every entity or the ones named, a page at a time |
| `home-assistant::home::actions::list` | Home Assistant's actions with their fields and the kinds they target |
| `home-assistant::home::reach` | The entities an action on a target reaches, as Home Assistant expands the target, with a group's and a scene's members and the other players of a speaker group, and the facts the layer judges each by |
| `home-assistant::home::act` | Runs an action; `NotFound` when Home Assistant has no such action, `Refused` with its reason otherwise |
| `home-assistant::home::history` | How entities' states changed over a window, a page of entities at a time |
| `home-assistant::home::image` | Puts a camera's or an image entity's current picture with an HTTP PUT at the signed address of iii's storage the layer gives for its type (JPEG, with Home Assistant's `image/jpg`, PNG, WebP or GIF; any other type is refused), and answers its type and size: the picture never crosses the engine, and neither Home Assistant's token nor the address goes anywhere else |
| `home-assistant::home::media::search` | Searches through Music Assistant when Home Assistant has it, else through a player that searches |
| `home-assistant::home::media::browse` | A player's media library, a level at a time |

`reach` says, for each entity, its kind and device class, its own name and the name of its device, for a heater or a hot-water tank the unit Home Assistant keeps temperatures in (from `get_config`), whether it is hidden (the switch behind a "Switch as X" lock or cover, or an add-on's own switch), whether it is opaque (a script, an automation, a scene from an integration, an entity of a platform that runs its author's words or works a switch its author chose, such as `template`, `universal`, `command_line`, `switch_as_x` or `generic_thermostat`, one of a kind these can make that has no registry entry to say so, and a scene that lists nothing it sets), whether a light dims or changes colour, and the other entities on its device; and whether nobody is home (no `person` is `smart-home`).

Every operation (`act`, `reach`, `image` and each read: `info`, `areas`, `devices`, `states`, `actions`, `history`, `media::search`, `media::browse`) takes calls from the worker `smart-home` alone, read from the invocation: any other caller is refused before anything reaches Home Assistant. `on-config-change` is the configuration worker's. A named old-style `group.*` is reported beside the members Home Assistant expands it to, since the layer wants every entity a call names reported back.

An action waits a second at most for a connection to Home Assistant, so that none runs for a caller that waits that long and gave up. One that found no connection says that it was not sent. One that Home Assistant took on and then failed may have acted on some of its entities, and its failure says so. That goes for data it refused too: a scene, a script, a template or `homeassistant.*` hands data on to other actions, and some may have run before one refused it.

Every id is checked where it enters (an entity id is two plain parts, other ids plain), and a picture is fetched only from a path of plain segments at Home Assistant's address, no redirect followed.

Short-lived credentials Home Assistant puts in what it answers (`entity_picture`, `access_token`, `token=` and `authSig=` in addresses, a stream's path) are withheld from every state, history point, change and action answer, and so is any credential in an address its error messages quote (a user and password, a token, key or signature in the query).

## What a person can do, and how

What each thing a person does at home takes from this worker; agents ask the layer, which calls these. What no function can do, the layer's own functions refuse with `NotPossible`, saying why and where instead.

| What a person does at home | Through an API (function) | Needs another route | Not possible |
| --- | --- | --- | --- |
| See rooms, devices, sensors | `home-assistant::home::areas::list`, `home-assistant::home::devices::list`, `home-assistant::home::states::list` |  |  |
| Switch, dim and set lights, heating, blinds, fans | `home-assistant::home::act` |  |  |
| Know what an action would reach before it runs | `home-assistant::home::reach` |  |  |
| See when something happened | `home-assistant::home::history`, as far back as Home Assistant's recorder keeps |  |  |
| Start something when the washer finishes | each state change, reported to `smart-home::changes::report` |  |  |
| See an appliance's programme and time left | `home-assistant::home::states::list`, from the appliance integration's sensors |  | `smart-home::appliances::start`: a programme the appliance was not armed for remotely |
| Run, switch on or off scenes, automations, scripts | `home-assistant::home::act` | `smart-home::automations::edit`: create or edit them in Home Assistant's own interface or its MCP server |  |
| What plays where; play, pause, volume, group | `home-assistant::home::states::list`, `home-assistant::home::act` |  |  |
| Find music to play | `home-assistant::home::media::search`, `home-assistant::home::media::browse` |  |  |
| Announce a clip over the music | `home-assistant::home::act` with `announce` (Home Assistant accepted it) | `smart-home::media::confirm`: confirmed playback needs a worker on the home network that hears the speaker |  |
| Start, send home and map a vacuum, and its own room or zone commands | `home-assistant::home::act`, `home-assistant::home::image`; a robot's own commands once the layer's `ask` and `call-sensitive` allow them |  |  |
| See a camera's picture | `home-assistant::home::image` | `smart-home::cameras::stream`: a live stream, in Home Assistant's own interface |  |
| Pair a new device |  | `smart-home::devices::pair`: Home Assistant's own interface takes over | `smart-home::devices::pair`: someone presses pair on the device |
| See whether Home Assistant answers | `home-assistant::home::info` |  |  |
| See energy use | `home-assistant::home::states::list` (energy, power, gas and water sensors), `home-assistant::home::history` |  |  |
| See who is home | `home-assistant::home::states::list` (`person`, `device_tracker`), `home-assistant::home::history`, each change reported to `smart-home::changes::report` |  |  |
| Send a notification | `home-assistant::home::act` (`notify.*`), once the layer's `ask` and `call-sensitive` allow it |  |  |
| Ask the voice assistant | `home-assistant::home::act` (`conversation.process`), once the layer's `ask` and `call-sensitive` allow it |  |  |
| Arrange a dashboard |  | `smart-home::dashboards::edit`: Home Assistant's own interface |  |
| Start, stop or restart an add-on; install one | `home-assistant::home::act` (`hassio.addon_*`), once the layer allows it | `smart-home::addons::install`: Home Assistant's own interface |  |
| Take a backup; restore one | `home-assistant::home::act` (`backup.create`), once the layer allows it | `smart-home::backups::restore`: Home Assistant's own interface |  |
| Manage who may use the home |  | `smart-home::users::manage`: Home Assistant's own interface |  |

Through an API: 19 rows. Another route: 8. Not possible: 2.

## Permissions

`iii-permissions.yaml` denies agents every `home-assistant::home::…` function, and agent-guard denies `home-assistant::*` by default: `act` runs any action, a lock's included, and only the layer judges a call first. Neither is the only defence: every operation refuses every caller but `smart-home` itself (`fromLayer()`), and `act` runs only the entities the layer judged, by id: the layer sends it what `reach` resolved an area or a device to, never the area or device to resolve again. That check is a name: the engine's name for the calling worker. While `smart-home` is not running, another process the engine lets in (a worker of the same user, say) can register as `smart-home` and pass it; it holds as far as the engine's workers are trusted to be who they say. `home-assistant::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each invocation is one wide event in the engine's logs, with an `act` action and the counts of targeted entities, devices and areas, never their ids or its data, which may hold a code. List, history, search and browse calls log result counts. The worker imports `iii-effect/private` before anything else, so every function's input and output, and with them what a home holds, stays out of the engine's traces.

A state change during a reconnect gap, such as while Home Assistant restarts or the connection drops, is never reported. `smart-home::states::list` and `smart-home::history` are the record; `smart-home::on-change` is a signal of the moment. Unreadable WebSocket messages, invalid `state_changed` events and changes displaced by buffer overflow are counted on a wide event as `dropped_unreadable_message`, `dropped_bad_change` and `dropped_overflow`. The change buffer keeps the newest changes when it fills. A report the layer refuses (`HOME_BACKENDS` does not name this worker, or `smart-home` is down), a connection that fails and Connect answering no account are each logged once per reason, by its code, and once when they work again, never at every batch or attempt; reporting and connecting go on.
