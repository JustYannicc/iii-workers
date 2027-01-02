FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 strace ca-certificates curl && rm -rf /var/lib/apt/lists/*
WORKDIR /trial
ARG AGENT
COPY check.sh one-turn.py check-network.py ${AGENT}.py ./
RUN bash check.sh install "$AGENT"
USER node
ENTRYPOINT ["bash","check.sh","turn"]
