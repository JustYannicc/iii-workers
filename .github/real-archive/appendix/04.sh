cd "$OWNER"
git clone https://github.com/JustYannicc/workers tailscale-source
cd tailscale-source
git checkout --detach f058083102e3afc98a8a57b0ee8e02ede7112572
cd tailscale
cargo build --release --locked --bin tailscale
cp target/release/tailscale "$OWNER/downloads/tailscale-worker"
cd "$OWNER"
downloads/tailscale-worker --help > /dev/null && sha256sum downloads/tailscale-worker
