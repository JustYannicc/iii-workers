---
name: home
description: >-
  Reads and controls a home: rooms, devices and every sensor's state, lights, heating, locks, media players and speakers, vacuums, and appliances such as a washer's programme and time left; history of any state, and an event on every change. Use it when a person asks what is on, open, playing or running at home, wants something there switched, played or cleaned, or an automation should start from something that happened at home.
---

# home

This worker is the home as functions, whatever runs it: one or more backends (such as `home-assistant`) sit behind it. Every id is `<backend>:<the backend's own id>`: areas (`home-assistant:kitchen`), devices, and entities (`home-assistant:light.ceiling`), each with one state, a `kind` (light, lock, sensor, …) and its attributes. Areas group devices; an entity's area is its own, else its device's. Lists come a page at a time (`next_cursor`) and name each backend that could not answer under `problems`.

Acting is one function, `home::actions::call`, that runs an everyday action (lights, switches, heating, covers, media, vacuums) on entities, devices or areas. The other acting functions are shortcuts for common jobs. Anything else, and anything that could do harm (locks, the oven, a garage door, starting a vacuum while nobody is home or `person` is withheld, a script or automation the person did not mark trusted), is refused with `Sensitive`; it runs only through `home::actions::call-sensitive`, which waits for a person's yes.

## When to Use

- A person asks what is on, open, warm or running: `home::states::list` with `area`, `kind` or `query`; one entity with `home::states::get`.
- A person names a room or a device you do not have the id of: `home::areas::list` or `home::devices::list` with `query`, then filter states by `area` or `device`.
- A person wants something switched, set or started: `home::actions::list` with `kind` for the action and its `data`, then `home::actions::call`. Target an area to act on the whole room.
- An everyday action is everyday only with the data its setting names: a key it does not take, a value out of range, a template, an entity id the target does not name, speech, an announcement or an address to play makes it `Sensitive`.
- `home::actions::call` fails with `Sensitive`: call `home::actions::ask` with the same input, show the person its `words`, and call `home::actions::call-sensitive` with the `quote` and those `words` unchanged; it runs only once the person allows that call in approval-gate. `NeedsPersonApproval` means no person allowed exactly that call (or the allow was used); `QuoteRefused` means the quote is used, expired or the words changed: ask again.
- A person asks when something happened or how a value moved: `home::history` with the entities and a window.
- Music or a spoken clip on a speaker: `home::media::players` for where, `home::media::search` for what, `home::media::play` (`announce: true` for a clip over the music); pause, volume and grouping with `home::media::control`.
- A file in the person's own storage (a briefing) on speakers, by a schedule or by you: `home::media::play-from-storage` with `bucket`, `key` and `players`, never an address. On `denied` or `NotAllowed`, ask the person to check the players and buckets in `plays-from-own-storage`. On `rules_unavailable`, wait for the rules to return. If a group reaches another player, check the grouping with the person before retrying. Backends can miss members and groups can change. An announcement still needs a person by default.
- The vacuum: `home::vacuums::list` (its areas, map), `home::vacuums::clean` with `areas` for rooms, `home::vacuums::command` to dock. Its map is a picture from `home::image`; call `home::image::link` with the returned key to open it.
- A person asks to see a camera picture: call `home::image`, then `home::image::link` with its key. The link opens one picture for `pictures.minutes` minutes; anyone holding it can open it until then.
- A washer, dryer or oven: `home::appliances::list` gives programme, phase, minutes left and when it ends.
- A scene or an automation the person keeps in the backend: `home::scenes::list` and `home::scenes::activate`; `home::automations::list`, `home::automations::run`, `home::automations::enable`.
- Something does not answer: `home::backends::list` says which backends are connected and why one is not.

## Boundaries

- It reads and acts; it does not add devices, pair radios or change the backend's configuration. Do that in the backend itself.
- A state right after an action is what the backend knew when the action returned; a device may report later. Observe `home::on-change` for what follows.
- A call is judged by everything it reaches, a group's or a scene's members included. Scripts and automations do whatever their author wrote, so they run without asking only when the person listed them as trusted.
- By default `withheld` hides `person` and `device_tracker` entities. Naming one returns `NotFound`. Do not retry or infer presence from an approval request. With `person` withheld, actions on `sensitive.away` always need approval.
- Never pass a lock's or an alarm's code: `home::actions::ask` refuses any call carrying one (`Refused`). The backend keeps the default code; ask without it.
- Media URIs depend on what drives the player: Music Assistant takes names and its own URIs, Sonos takes `spotify:` URIs and http(s) addresses.

## Functions

- `home::backends::list` — the backends, whether each is connected and on this layer's contract
- `home::areas::list` — floors and areas (rooms) with their ids
- `home::devices::list` — devices with their area and entities; filter by area or words
- `home::devices::get` — one device and its entities' states
- `home::states::list` — current states, filtered by area, device, kind, entities or words
- `home::states::get` — one entity's state and attributes
- `home::actions::list` — the actions on offer, their data fields, and which are sensitive
- `home::actions::call` — run an everyday action on entities, devices or areas; refuses the rest with `Sensitive`
- `home::actions::ask` — quote an action that needs a person, in words; runs nothing
- `home::actions::call-sensitive` — run a quoted action, once a person allowed exactly it
- `home::history` — how entities' states changed over a window
- `home::image` — a camera's or a vacuum map's current picture, checked and stored under a random recorded key in the machine's `HOME_PICTURES_BUCKET`; returns its bucket, entity, key, type and size
- `home::image::link` — a link to a recorded picture within `pictures.minutes`; anyone holding it can open it until then, and a cron job removes expired recorded pictures every minute
- `home::scenes::list` — scenes and what each sets
- `home::scenes::activate` — activate a scene
- `home::automations::list` — automations and scripts, whether on, when they last ran
- `home::automations::run` — run an automation (its conditions checked unless `skipConditions`) or a script now
- `home::automations::enable` — turn an automation on or off
- `home::media::players` — every media player, what it plays, volume and group
- `home::media::play` — play a name, URI or address on players, or announce a clip
- `home::media::play-from-storage` — play a stored file (bucket and key) on players the rule `plays-from-own-storage` lists
- `home::media::control` — play, pause, skip, volume, seek, shuffle, repeat, group
- `home::media::search` — find music or media the players can play
- `home::media::browse` — browse a player's library a level at a time
- `home::vacuums::list` — vacuums and mowers with state, battery, map, areas
- `home::vacuums::clean` — start a vacuum everywhere or in areas
- `home::vacuums::command` — dock, pause, stop or locate a vacuum
- `home::appliances::list` — appliances' programme, phase, minutes left and end time
- `home::devices::pair`, `home::cameras::stream`, `home::automations::edit`, `home::media::confirm`, `home::appliances::start`, `home::dashboards::edit`, `home::addons::install`, `home::backups::restore`, `home::users::manage` — each refuses with `NotPossible`: its `reason` says why and its `route` where a person does it instead (pairing, a live stream, writing automations, confirmed playback, an appliance not armed for remote start, dashboards, installing add-ons, restoring a backup, managing users)
- `home::on-change` — event: an entity's state changed (observe it, below)

## Observing events

`home::on-change` is raised for each change of an entity's state: the washer's status went to `finished`, a door opened, the temperature moved. It is a signal of the moment and may be lost (a backend reconnecting reports nothing in its gap): `home::states::list` and `home::history` are the record. A change of attributes alone (a light dimmed, a new song) is raised only for the kinds of the `attributeChanges` setting. Observe it with a filter, never for every change: a home has hundreds of sensors.

The event carries the entity's new state in the shape of `home::states::get`, plus `previous` (the state before) and `attributesOnly`. Filter on `input.entity`, `input.kind`, `input.area`, `input.deviceClass` or `input.state`.

```ts
worker.registerFunction("myapp::washer-done", async ({ input }) => {
  if (input.previous !== "finished") await notify(`${input.name} is done`);
  return null;
});
worker.observe(
  {
    function_id: "home::on-change",
    filters: {
      "input.entity": { $eq: "home-assistant:sensor.washer_status" },
      "input.state": { $eq: "finished" },
    },
  },
  "myapp::washer-done"
);
```
