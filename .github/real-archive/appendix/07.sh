cd "$OWNER/source"
VAULT_LABEL="$LAB_VAULT"
builder=examples/pool-runtime/managed/release.py
(
set -eu
for worker in pools access ledger watch gateway events onepassword
do
  pnpm pack-worker "$worker"
done
mkdir "$OWNER/proxy"
(cd examples/cliproxy && CGO_ENABLED=0 go build -mod=readonly -tags timetzdata -trimpath -o "$OWNER/proxy/pool-proxy" .)
cc -O2 -static -o "$OWNER/proxy/restrict" examples/pool-runtime/restrict.c
cp examples/cliproxy/CLIProxyAPI-LICENSE "$OWNER/proxy/"
cp "$OWNER/NOTICES.txt" "$OWNER/proxy/DEPENDENCY-NOTICES.txt"
python3 -IBS "$builder" stage --output "$OWNER/stage" --runtime "$RUNTIME" \
  --iii "$OWNER/downloads/iii" --slack "$OWNER/downloads/slack" --console "$OWNER/downloads/console.tar.gz" \
  --tailscale "$OWNER/downloads/tailscale-worker" \
  --tailscale-sha256 "$(sha256sum < "$OWNER/downloads/tailscale-worker" | cut -d ' ' -f 1)" \
  --archives "$OWNER/archives" --receipts "$OWNER/receipts" --proxy "$OWNER/proxy" \
  --backend onepassword --vault "$VAULT_LABEL"
)
find "$OWNER/stage" -type f | wc -l
