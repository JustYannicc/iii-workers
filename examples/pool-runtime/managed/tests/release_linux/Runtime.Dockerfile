FROM ubuntu@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update && apt-get install -y --no-install-recommends python3 ca-certificates libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=0555 node tailscale tailscaled /usr/local/bin/
COPY --chmod=0444 test.crt /usr/local/share/ca-certificates/
RUN update-ca-certificates
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/test.crt
ARG REVISION
RUN echo "$REVISION" > /etc/runtime-revision
CMD []
