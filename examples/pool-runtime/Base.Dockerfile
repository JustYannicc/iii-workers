# A digest-pinned Linux ARM64 image with Node, Python, the Tailscale CLI and tailscaled.
ARG RUNTIME=scratch
FROM ${RUNTIME}
USER root
COPY --chmod=0555 iii /usr/local/bin/iii
COPY --chown=10001:10001 pool/ /opt/pool/
ENV PATH=/usr/local/bin:$PATH HOME=/opt/pool/home III_TELEMETRY_ENABLED=false
USER 10001:10001
WORKDIR /opt/pool/project
RUN --network=none test "$(node --version)" = v26.15.0 && \
    command -v python3 && \
    cli="$(tailscale version)" && daemon="$(tailscaled --version)" && \
    test -n "$cli" && test "${cli%%[[:space:]]*}" = "${daemon%%[[:space:]]*}" && \
    ./workers/tailscale/tailscale --help >/dev/null && \
    iii --no-update-check compose build --frozen && \
    for worker in gateway access ledger watch events; do node --check "workers/$worker/dist/index.js" || exit 1; done
