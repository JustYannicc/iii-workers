FROM ubuntu@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update && apt-get install -y --no-install-recommends python3 ca-certificates libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=0555 node tailscale tailscaled /usr/local/bin/
COPY --chmod=0444 test.crt /usr/local/share/ca-certificates/
# Check the loader against the exact pinned Node before accepting this base.
RUN if ldd /usr/local/bin/node | grep -Fq 'libatomic.so.1 => not found'; then echo 'Node requires missing libatomic'; fi
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/* && update-ca-certificates
RUN --network=none test "$(node --version)" = v26.15.0
RUN --network=none tailscale version && tailscaled --version
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/test.crt
ARG REVISION
RUN echo "$REVISION" > /etc/runtime-revision
CMD []
