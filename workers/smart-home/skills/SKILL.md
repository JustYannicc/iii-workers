---
name: smart-home
description: >-
  Reads and controls a home: rooms, devices and every sensor's state, lights, heating, locks, media players and speakers, vacuums, and appliances such as a washer's programme and time left; history of any state, and an event on every change. Use it when a person asks what is on, open, playing or running at home, wants something there switched, played or cleaned, or an automation should start from something that happened at home.
---

# smart-home

This worker is the home as functions, whatever runs it: one or more backends (such as `home-assistant`) sit behind it. Every id is `<backend>:<the backend's own id>`: areas (`home-assistant:kitchen`), devices, and entities (`home-assistant:light.ceiling`), each with one state, a `kind` (light, lock, sensor, …) and its attributes. Areas group devices; an entity's area is its own, else its device's. Lists come a page at a time (`next_cursor`) and name each backend that could not answer under `problems`.

Read without asking. Before changing anything at home, get one approval for the whole action, including a scene or several targets. Setting volume before playback or fan speed before vacuuming takes two actions and can require two approvals. Only the exceptions the person chose in **These may change without asking** can run directly, and all other checks still apply. Never change the exceptions to complete a request.

## When to Use

- A person asks what is on, open, warm or running: `smart-home::states::list` with `area`, `kind` or `query`; one entity with `smart-home::states::get`.
- A person names a room or a device you do not have the id of: `smart-home::areas::list` or `smart-home::devices::list` with `query`, then filter states by `area` or `device`.
- To change something, find the action and its data with `smart-home::actions::list`. Use one target list for all devices receiving the same change. If the action is sensitive, go straight to `smart-home::actions::ask`. Otherwise try `smart-home::actions::call`.
- If a shortcut returns `Sensitive`, use the corresponding action with `smart-home::actions::ask`, such as `scene.turn_on` for a scene. For a temperature change, show the quoted old and new setpoints, including any unknown value or unit. If `ask` answers `Refused` because too much has to be named, ask for fewer devices at a time.
- When approval is needed, call `smart-home::actions::ask` with the action input, show the person its `words`, and call `smart-home::actions::call-sensitive` with the `quote` and those `words` unchanged; it runs only once the person allows that call in approval-gate. `NeedsPersonApproval` means no person allowed exactly that call (or the allow was used); `QuoteRefused` means the quote is used or expired, the words changed, or a scene or a group holds something else now: ask again.
- A person asks when something happened or how a value moved: `smart-home::history` with the entities and a window.
- Music or a spoken clip on a speaker: `smart-home::media::players` for where, `smart-home::media::search` for what, `smart-home::media::play` (`announce: true` for a clip over the music); pause, volume and grouping with `smart-home::media::control`.
- A file in the person's own storage (a briefing) on speakers, by a schedule or by you: `smart-home::media::play-from-storage` with `bucket`, `key` and `players`, never an address. This shortcut requires player exceptions as well as the storage rule. On `denied` or `NotAllowed`, ask the person to check the players and buckets in `plays-from-own-storage`. On `rules_unavailable`, wait for the rules to return. If a group reaches another player, check the grouping with the person before retrying. Backends can miss members and groups can change. An announcement still needs a person by default.
- The vacuum: `smart-home::vacuums::list` (its areas, map), `smart-home::vacuums::clean` with `areas` for rooms, `smart-home::vacuums::command` to dock. Its map is a picture from `smart-home::image`; call `smart-home::image::link` with the returned key to open it.
- A person asks to see a camera picture: call `smart-home::image`, then `smart-home::image::link` with its key. The link opens one picture for `pictures.minutes` minutes; anyone holding it can open it until then.
- A washer, dryer or oven: `smart-home::appliances::list` gives programme, phase, minutes left and when it ends.
- A scene or an automation the person keeps in the backend: `smart-home::scenes::list` and `smart-home::scenes::activate`; `smart-home::automations::list`, `smart-home::automations::run`, `smart-home::automations::enable`.
- On `Unavailable`, report that the home could not be checked. Look at `problems` before treating any empty list as complete. `smart-home::backends::list` says which backends are connected and why one is not.

## Boundaries

- It reads and acts; it does not add devices, pair radios or change the backend's configuration. Do that in the backend itself.
- A state right after an action is what the backend knew when the action returned; a device may report later. Observe `smart-home::on-change` for what follows.
- Home checks every entity reached, including group and scene members. Scripts and automations also need explicit trust. An always-ask rule overrides any exception.
- By default `withheld` hides `person` and `device_tracker` entities. Naming one returns `NotFound`. Do not retry or infer presence from an approval request. With `person` withheld, actions on `sensitive.away` always need approval.
- After any failure of a change, read its `reason`: where it ran or may have happened, look at the state before trying again.
- Never pass a lock's or an alarm's code: `smart-home::actions::ask` refuses any call carrying one (`Refused`). The backend keeps the default code; ask without it.
- Media URIs depend on what drives the player: Music Assistant takes names and its own URIs, Sonos takes `spotify:` URIs and http(s) addresses.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

## Functions

- `smart-home::backends::list` — the backends, whether each is connected and on this layer's contract
- `smart-home::areas::list` — floors and areas (rooms) with their ids
- `smart-home::devices::list` — devices with their area and entities; filter by area or words
- `smart-home::devices::get` — one device and its entities' states
- `smart-home::states::list` — current states, filtered by area, device, kind, entities or words
- `smart-home::states::get` — one entity's state and attributes
- `smart-home::actions::list` — the actions on offer, their data fields, and which are sensitive
- `smart-home::actions::call` — request a read or an exempt action on entities, devices or areas, returning `Sensitive` when approval is needed
- `smart-home::actions::ask` — quote an action that needs a person, in words; runs nothing
- `smart-home::actions::call-sensitive` — run a quoted action, once a person allowed exactly it
- `smart-home::history` — how entities' states changed over a window
- `smart-home::image` — a camera's or a vacuum map's current picture, checked and stored under a random recorded key in the machine's `HOME_PICTURES_BUCKET`; returns its bucket, entity, key, type and size
- `smart-home::image::link` — a link to a recorded picture within `pictures.minutes`; anyone holding it can open it until then, and a cron job removes expired recorded pictures every minute
- `smart-home::scenes::list` — scenes and what each sets
- `smart-home::scenes::activate` — activate a scene
- `smart-home::automations::list` — automations and scripts, whether on, when they last ran
- `smart-home::automations::run` — run an automation (its conditions checked unless `skipConditions`) or a script now
- `smart-home::automations::enable` — turn an automation on or off
- `smart-home::media::players` — every media player, what it plays, volume and group
- `smart-home::media::play` — play a name, URI or address on players, or announce a clip
- `smart-home::media::play-from-storage` — play a stored file on exempt players covered by `plays-from-own-storage`
- `smart-home::media::control` — play, pause, skip, volume, seek, shuffle, repeat, group
- `smart-home::media::search` — find music or media the players can play
- `smart-home::media::browse` — browse a player's library a level at a time
- `smart-home::vacuums::list` — vacuums and mowers with state, battery, map, areas
- `smart-home::vacuums::clean` — start a vacuum everywhere or in areas
- `smart-home::vacuums::command` — dock, pause, stop or locate a vacuum
- `smart-home::appliances::list` — appliances' programme, phase, minutes left and end time
- `smart-home::on-change` — event: an entity's state changed (observe it, below)

These functions always return `NotPossible`. Use the suggested `route` instead of retrying.

- `smart-home::devices::pair` — where to pair a device
- `smart-home::cameras::stream` — how to view a live stream
- `smart-home::automations::edit` — where to edit an automation
- `smart-home::media::confirm` — how to check whether playback started
- `smart-home::appliances::start` — how to start an appliance
- `smart-home::dashboards::edit` — where to change a dashboard
- `smart-home::addons::install` — where to install an add-on
- `smart-home::backups::restore` — where to restore a backup
- `smart-home::users::manage` — where to manage home users

## Observing events

`smart-home::on-change` is raised only while observed. Deduplicate by `event_id`. For example, the washer's status went to `finished`, a door opened, the temperature moved. It is a signal of the moment and may be lost (a backend reconnecting reports nothing in its gap): `smart-home::states::list` and `smart-home::history` are the record. A change of attributes alone (a light dimmed, a new song) is raised only for the kinds of the `attributeChanges` setting. Observe it with a filter, never for every change: a home has hundreds of sensors.

The event carries the entity's new state in the shape of `smart-home::states::get`, plus `previous` (the state before) and `attributesOnly`. Filter on `input.entity`, `input.kind`, `input.area`, `input.deviceClass` or `input.state`.

```ts
worker.registerFunction("myapp::washer-done", async ({ input }) => {
  if (input.previous !== "finished") await notify(`${input.name} is done`);
  return null;
});
worker.observe(
  {
    function_id: "smart-home::on-change",
    filters: {
      "input.entity": { $eq: "home-assistant:sensor.washer_status" },
      "input.state": { $eq: "finished" },
    },
  },
  "myapp::washer-done"
);
```
