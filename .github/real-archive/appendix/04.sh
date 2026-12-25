cd "$OWNER"
git clone https://github.com/JustYannicc/workers tailscale-source
cd tailscale-source
git checkout --detach 273bfc052768c9721b105ce431c0c188b3ad20ba
cd tailscale
cargo build --release --locked --bin tailscale
cp target/release/tailscale "$OWNER/downloads/tailscale-worker"
cd "$OWNER"
downloads/tailscale-worker --help > /dev/null && sha256sum downloads/tailscale-worker
