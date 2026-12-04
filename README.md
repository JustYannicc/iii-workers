# iii-workers

Workers for [iii](https://iii.dev) that make it usable for knowledge work, built for [Signalbox](https://signalbox.run). One folder per worker in [workers/](workers/).

`workers/hello` is the smallest complete worker and the template for new ones. Workers are written in Effect with one evlog wide event per invocation, through [packages/iii-effect](packages/iii-effect).

```sh
pnpm install
cp .env.example .env        # point III_URL at your engine
pnpm --filter signalbox-hello dev
pnpm call hello::greet '{"name":"Ada"}'   # prints the result, and the call's trace id on stderr
pnpm new-worker inbox                     # starts workers/inbox, a renamed copy of the template
```

- [CONTEXT.md](CONTEXT.md): what the words mean here.
- [docs/publishing.md](docs/publishing.md): how a worker gets onto the iii registry.
- [docs/upstream.md](docs/upstream.md): what of this could go to evlog or iii.

Apache-2.0.
