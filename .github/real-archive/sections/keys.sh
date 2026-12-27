(
set -euC
umask 077
install -d -m 700 "$INPUTS" "$ENGINE" "$KEYS"
install -d -m 700 -o 10001 -g 10001 "$ENGINE/state" "$ENGINE/vault" "$ENGINE/config" "$ENGINE/data"
openssl rand -hex 32 | tr -d '\n' > "$INPUTS/routing.key"
openssl rand -hex 32 | tr -d '\n' > "$INPUTS/vault.key"
openssl rand -base64 32 > "$ENGINE/secrets.key"
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$KEYS/scim-bearer"
openssl dgst -sha256 -r "$KEYS/scim-bearer" | cut -d ' ' -f 1
)
