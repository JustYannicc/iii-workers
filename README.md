# iii-workers

Workers for [iii](https://iii.dev) that make it usable for knowledge work, built for [Signalbox](https://signalbox.run). One folder per worker in [workers/](workers/).

`workers/greeter` is the smallest complete worker and the template for new ones. Workers are written in Effect with one evlog wide event per invocation, through [packages/iii-effect](packages/iii-effect).

| Worker | What it does |
| --- | --- |
| [greeter](workers/greeter) | Greets a name: proves an engine end to end, and is the template for new workers. |
| [signalbox-events](workers/events) | Stores every wide event and finds them by any field, each with its trace id. |
| [signalbox-reader](workers/reader) | Reads any link as text: pages, PDFs, office files, video and audio, posts on X. |
| [signalbox-media](workers/media) | Video and audio from a link: its details, captions, speech put into words, and the file into storage. |

```sh
pnpm install
cp .env.example .env        # point III_URL at your engine
pnpm --filter greeter dev
pnpm call greeter::greet '{"name":"Ada"}'  # prints the result, and the call's trace id on stderr
pnpm new-worker inbox                      # starts workers/inbox, a renamed copy of the template
```

- [CONTEXT.md](CONTEXT.md): what the words mean here.
- [docs/effect-on-iii.md](docs/effect-on-iii.md): what each part of Effect becomes on an iii engine, and how we know. The adapters are in [packages/iii-effect-adapters](packages/iii-effect-adapters), durable workflows in [packages/iii-effect-workflow](packages/iii-effect-workflow).
- [docs/publishing.md](docs/publishing.md): how a worker gets onto the iii registry.
- [docs/upstream.md](docs/upstream.md): what of this could go to evlog, iii or Effect.

Apache-2.0. Some tests are copied or ported from [Effect](https://github.com/Effect-TS/effect) under its MIT licence; [NOTICE](NOTICE) names them, the largest being `packages/iii-effect-workflow/tests/effect-suite/`.
