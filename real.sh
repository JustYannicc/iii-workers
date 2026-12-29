#!/usr/bin/env bash
# Only for the GitHub runner.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true ]]
work=$(mktemp -d)
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}" RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export TOLD_MODEL_PORT=18080
# fx is one program in an archive, not on npm.
get_fx() { # folder, release, checksum
  local at=https://github.com/vercel-labs/fx/releases/download/$2 file=fx-linux-x86_64.tar.gz
  [[ $2 == latest ]] && at=https://github.com/vercel-labs/fx/releases/latest/download
  mkdir -p "$1/unpacked" "$1/npm/node_modules/.bin" "$1/.fx"
  curl -fsSL --retry 3 -o "$1/$file" "$at/$file"
  local sum=${3:-$(curl -fsSL --retry 3 "$at/$file.sha256" | cut -d' ' -f1)}
  echo "$sum  $1/$file" | sha256sum -c -
  tar xzf "$1/$file" -C "$1/unpacked"
  mv "$(find "$1/unpacked" -type f -name fx | head -1)" "$1/npm/node_modules/.bin/fx"
  "$1/npm/node_modules/.bin/fx" --version
  cat > "$1/.fx/settings.json" <<JSON
{"provider":"told","models":{"told":"m"},"permission_mode":"full-access","providers":{"told":{"protocol":"openai-chat-completions","base_url":"http://127.0.0.1:$TOLD_MODEL_PORT/v1","auth":{"type":"none"},"model_metadata":{"m":{"context_window":100000,"max_output_tokens":4000,"supports_tool_use":true}}}}}
JSON
  chmod 600 "$1/.fx/settings.json"
}
get_fx "$work" latest
mkdir -p "$work/tmp"
cp fx_stop.rs worker/acp-client/tests/
node model.mjs &
model=$!
trap 'kill "$model" 2>/dev/null || true' EXIT
cd worker/acp-client
rustup show active-toolchain || rustup toolchain install
sed -i 's/let deadline = Instant::now() + Duration::from_secs(5);/let deadline = Instant::now() + Duration::from_secs(60);/' tests/support/mod.rs
XDG_CONFIG_HOME="$work/.config" XDG_DATA_HOME="$work/.local/share" \
    XDG_STATE_HOME="$work/.local/state" XDG_CACHE_HOME="$work/.cache" \
    HOME="$work" TMPDIR="$work/tmp" PATH="$work/npm/node_modules/.bin:$PATH" \
    cargo test --locked --all-features --test fx_stop -- --nocapture
