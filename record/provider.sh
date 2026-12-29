#!/usr/bin/env bash
# In the provider's place: once it is registered, points it at the stand-in, then it finds its model there.
P=$HARNESS_E2E_PORT
( for _ in $(seq 60); do
    sleep 1
    "$III_BIN" call configuration::set --port "$P" --json '{"id":"llm-router","value":{"default_provider":"anthropic","providers":{"anthropic":{"api_key":"made-up-not-a-key","api_url":"http://127.0.0.1:18099/v1/messages"}}}}' && exit 0
  done ) &
exec "$REAL_PROVIDER" "$@"
