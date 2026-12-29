cd "$RELEASE"
umask 077
chmod 600 "$ENGINE/secrets.key" "$ENGINE/tailscale.yaml" "$ENGINE/bootstrap"
chown 10001:10001 "$ENGINE/secrets.key" "$ENGINE/tailscale.yaml" "$ENGINE/bootstrap"
SETUP=$(mktemp -d)
printf 'node_guard:\n  ports: []\n  allow: []\n' > "$SETUP/tailscale.yaml"
openssl rand -hex 32 | tr -d '\n' > "$SETUP/admin.key"
chown 10001:10001 "$SETUP/tailscale.yaml" "$SETUP/admin.key"
SCRATCH=uid=10001,gid=10001,mode=0700,nosuid,nodev,exec
docker run --detach --init --name pool-vault-setup --pull never --read-only --log-driver none \
  --cap-drop ALL --security-opt no-new-privileges:true --env III_DISABLE_TRACE_PAYLOADS=1 \
  --env POOL_EVENTS_FAILURE_MODE=redacted --env POOL_ONEPASSWORD_FAILURE_MODE=redacted \
  --tmpfs "/run/pool/home:$SCRATCH" --tmpfs "/run/pool/state:$SCRATCH" --tmpfs "/tmp:$SCRATCH" \
  --tmpfs "/opt/pool/project/.iii:$SCRATCH" --tmpfs "/opt/pool/project/config:$SCRATCH" \
  --tmpfs "/opt/pool/project/data:$SCRATCH" \
  --mount "type=bind,source=$ENGINE/vault,target=/run/pool/vault" \
  --mount "type=bind,source=$ENGINE/secrets.key,target=/private/secrets.key,readonly" \
  --mount "type=bind,source=$ENGINE/bootstrap,target=/private/onepassword/bootstrap,readonly" \
  --mount "type=bind,source=$SETUP/tailscale.yaml,target=/private/tailscale.yaml,readonly" \
  --mount "type=bind,source=$SETUP/admin.key,target=/identity/admin.key,readonly" \
  "$(node -p 'require("./release.json").images.engine')"
