ARG RUNTIME
FROM ${RUNTIME}
USER root
RUN --network=none --mount=type=bind,source=check_runtime.py,target=/check_runtime.py /usr/bin/python3 -IBS /check_runtime.py
COPY --chmod=0555 iii /usr/local/bin/iii
COPY --chmod=0444 front-settings.yaml /opt/front/engine.yaml
RUN --network=none install -d -m 0700 -o 10009 -g 10009 /run/front/home /var/lib/front/config
ENV HOME=/run/front/home III_TELEMETRY_ENABLED=false III_DISABLE_TRACE_PAYLOADS=1
USER 10009:10009
WORKDIR /run/front/home
ENTRYPOINT ["/bin/sh", "-ec", "umask 077 && exec /usr/local/bin/iii --no-update-check --config /opt/front/engine.yaml"]
CMD []
