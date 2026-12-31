(
set -eu
umask 077
test "$(sha256sum < "$ARCHIVE" | cut -d ' ' -f 1)" = "$RELEASE_SHA256"
mkdir -p -m 700 "$(dirname "$RELEASE")"
mkdir -m 700 "$RELEASE"
tar -xzf "$ARCHIVE" --no-same-owner -C "$RELEASE"
test "$(node --version)" = v26.15.0
)
cd "$RELEASE"
