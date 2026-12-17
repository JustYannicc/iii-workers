# Gateway acceptance

From the repository root on macOS or Linux, with the workspace installed, Go and the [scratch engine prerequisites](../../../../README.md) available, run

```sh
pnpm exec node workers/gateway/tests/acceptance/personal.ts
```

The command builds CLIProxyAPI v8.1.29 in a temporary directory. Go modules and the pinned iii engine and stock workers may download on first use. The engine command runs with a fresh home, configuration, state and ports. No existing engine or proxy is needed. All model calls go to a synthetic provider on loopback.

A refused key must stop before the provider. A valid call must return the provider's response. Once the first chunk reaches the client, the command stops the proxy. The stream must break, the next call must fail and a new proxy must serve another request. The provider must receive exactly three calls. The command requires all five turn events and spans and checks engine telemetry and process output for the injected text, session and keys.

This exercises personal mode, where the gateway records caller and conversation fingerprints. It checks raw values only. It does not establish privacy or recovery for team mode.
