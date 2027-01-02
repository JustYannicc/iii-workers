FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 strace ca-certificates curl && rm -rf /var/lib/apt/lists/*
WORKDIR /trial
COPY check.sh one-turn.py replies.py check-network.py ./
RUN bash check.sh install
USER node
ENTRYPOINT ["bash","check.sh"]
