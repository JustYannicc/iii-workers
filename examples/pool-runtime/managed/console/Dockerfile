ARG RUNTIME
FROM ${RUNTIME}
USER root
COPY --chmod=0555 ade console_start.py /opt/console/
COPY --chmod=0444 config.yaml workspace.json /opt/console/
# Starting the console here refuses a base whose C library is older than the one it was built for.
RUN --network=none set -eu; chmod 0755 /opt /opt/console; /opt/console/ade --manifest >/dev/null
USER 10011:10011
WORKDIR /run/console
ENTRYPOINT ["/usr/bin/python3", "-IBS", "/opt/console/console_start.py"]
CMD []
