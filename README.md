# VoiceInk component measurements

The workflow builds the pinned macOS app with one extra Swift file.
The launch argument selects a component instead of starting onboarding.
Each process runs 100 rounds. The runner records aggregate counts only.
There is no microphone input, clipboard access, transcription request or
saved screenshot. Screen capture uses one synthetic window in the same
process. The stream case uses 100 ms of silent PCM per connection and
includes the batch model preparation that happens alongside connection.
It measures model setup and teardown, without a full recognition pass.

## Reading a run

- `0` follows setup. `shown` is an extra sample with the first panel on screen.
  The numbered rows follow dismissal or completion. `idle` is taken ten
  seconds after the last round. `exit+2s` and `exit+10s` are system counts
  after the process has exited.
- `all` and `held` are system-wide IOSurface and IOSurfaceClient counts.
  `ownerless` is their signed difference, an estimate that can be negative.
- The heap columns count instances grouped by runtime class. NSWindow,
  NSPanel (including the three app panel subclasses), CALayer, backing
  layers and shape layers are separate columns. The weak counts cover
  just the panels, content views and root layers seen by the driver.
- Activity counters such as `timerTicks` are cumulative. The capture control
  contributes one screenshot and Vision request. `cancelledShot` means
  cancellation was already set when the image arrived. `visionCancel`
  counts invocations of the Vision cancellation handler.
- A missing model is reported as a skip. A failed control, unrecognized
  heap table or incomplete sample sequence makes the measurement incomplete.

## Object lifetimes in the pinned source

| Stage | Per recording | Ownership and release |
| --- | --- | --- |
| Shortcut and mode | Dispatch task, presentation and start IDs, audio URL, permission and mode callbacks | RecordingShortcutManager and RecorderUIManager persist. The tap and lifecycle observers are installed for the manager lifetime. VoiceInkEngine checks the active ID and waits for or cancels mode selection. |
| Recorder UI | Panel, window controller, hosting view, SwiftUI state and subscriptions, notch metrics, popover delay, transcript scroll view and mask | Each window manager keeps its view factory. Hide orders out and closes the window and clears both references. The engine holds the presenter weakly. The popover work item finishes or is cancelled on hover. |
| Meter and processing | BarsView, 15 layers, display link and weak target, spinner layers and animation, progress timer | Dismantle or detachment invalidates the link. The spinner relies on layer disposal. ProgressAnimation invalidates the repeating timer on disappearance. LayerMotion commits each implicit-action suppression transaction synchronously. |
| Audio | Playback ID, pause, mute and restore tasks, sleep assertion, output file, chunk gate, PCM blocks and callbacks | Recorder keeps the prepared input unit and buffers across compatible recordings. Stop drains callbacks and writes, closes the file, clears the chunk callback, cancels delayed actions, releases the sleep assertion and schedules restoration. SoundPlaybackEngine reuses its players. |
| Context | Snapshot store, clipboard string, vocabulary preparation and extraction tasks, capture service, window hints, shareable content, filter, configuration, image, Vision request, handler and observations | The engine keeps the store and tasks through the pipeline. Cancellation calls request.cancel during recognition. Locals live until the asynchronous calls return. Finishing vocabulary and clearing context cancel remaining work and drop the store. |
| Real-time audio | Session, service, startup, send and event tasks, chunk and event streams, provider, agreement state, audio slices, decoder state, ASR managers and optional commit signal | The engine holds the session. Finalization or fallback finishes streams and disconnects. Cancellation also schedules disconnect. The provider awaits its loop and cleans its manager. Registry cleanup releases batch and VAD managers while retaining loaded models for reuse. |
| Processing and output | Transcription, configuration snapshots, selection capture, formatting and enhancement requests, delivery actions, metrics | The pipeline uses scoped callbacks and cancels context capture. The engine clears the session, URL and preparation task. SwiftData stores the transcription and outcome or metric. Audio history follows the app's retention settings. |
| Paste and learning | Queue and restoration tasks, pasteboard snapshot, item and read watcher, key events, observation token, field snapshots, observers and deadline tasks | CursorPaster serializes through restoration. The pasteboard may retain its provider until replacement. AutoLearnService ends observation on completion, cancellation, expiry or a new recording. Pending corrections have separate persistence. |
| Optional panels | Notification item, countdown, sizing host and timer, suggestion content, timeline and dismissal task | NotificationManager keeps one panel and clears its item after hiding. AutoLearnSuggestionController cancels dismissal, closes its panel and clears the reference on an empty update. |
