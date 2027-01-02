#!/bin/bash
# iii's released workers, iii-directory from the commit, made-up data, and two pictures. usage: stack.sh PROGRAM PICTURES
set -euo pipefail
unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME # the runner sets them past our own home folder
E=27710; U=27711; T="$RUNNER_TEMP/look"; S="$T/stack"; export HOME="$T/home" III_TELEMETRY_ENABLED=false
mkdir -p "$S/workers/iii-directory" "$HOME/.iii/agents" "$2"; cp "$1" "$S/workers/iii-directory/iii-directory"
for s in release-notes meeting-summary; do mkdir -p "$HOME/.agents/skills/$s"; printf -- '---\nname: %s\ndescription: Made up for a picture.\n---\n\n# Notes\n' "$s" > "$HOME/.agents/skills/$s/SKILL.md"; done
printf -- '---\nname: reviewer\ndescription: Reads a change before it goes out.\n---\n\nRead it.\n' > "$HOME/.iii/agents/reviewer.md"
{ printf 'namespace: default\nstartup_timeout: 300s\nstop_timeout: 5s\nengine: { url: "ws://127.0.0.1:%s" }\ncontainers:\n' $E
  for w in state:0.24.6 queue:0.22.11 cron:0.23.6 session-manager:1.7.6 llm-router:1.8.0 memory:0.3.36 secrets:0.2.9; do printf '  %s: { worker: "package://%s", version: "%s" }\n' ${w%:*} ${w%:*} ${w#*:}; done
  printf '  iii-directory:\n    worker: path://./workers/iii-directory\n    working_dir: .\n    scripts:\n      run: workers/iii-directory/iii-directory\n    config_override: { skills_folder: data/skills, agents_folder: agents, registry_search: false, auto_download: false }\n'
  printf '  ade:\n    worker: package://ade\n    version: "1.18.3"\n    start_after: [state, queue, cron, iii-directory]\n    config_override: { http_host: 127.0.0.1, http_port: %s, http_port_up_to: %s }\n    environment: { III_CONSOLE_ONBOARDING_AUTO_OPEN: "false", III_TELEMETRY_ENABLED: "false" }\n' $U $U; } > "$S/worker-compose.yaml"
(cd "$S" && nohup "$III" compose --up -f worker-compose.yaml > "$T/log" 2>&1 < /dev/null &)
call(){ timeout 15 "$III" call --engine ws://127.0.0.1:$E "$1" --json "$2"; }
up(){ curl -fs -m 2 -o /dev/null http://127.0.0.1:$U/ && call directory::mine::list '{}' && call memory::bank::list '{}' && call secrets::list '{}'; }
for n in $(seq 200); do up > /dev/null 2>&1 && break; sleep 2; done
up > /dev/null || { echo "::error::the stack is not up"; tail -n 60 "$T/log" | cut -c1-300; exit 1; }
call memory::rule::set '{"name":"keep-it-short","content":"Short answers, plain words."}' > /dev/null
call memory::rule::set '{"name":"learned","content":"- Likes tables."}' > /dev/null
for m in "Works from Lisbon" "Prefers tabs" "Ships on Tuesdays"; do call memory::save "{\"text\":\"$m\"}" > /dev/null; done
call secrets::set "{\"name\":\"DEMO_KEY\",\"value\":\"made-up-value-zebra\",\"manager_token\":\"$(cat "$HOME/.config/iii/secrets/manager.token")\"}" > /dev/null
call configuration::get '{"id":"default-memory"}' > "$T/m.json"
call configuration::set "$(node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(JSON.stringify({id:"default-memory",value:{...m.value,inject_memories:!m.value.inject_memories}}))' "$T/m.json")" > /dev/null
call directory::mine::list '{}' > "$T/list.json"; tr -d '\n' < "$T/list.json" | tr -s ' '; echo
if grep -qiE 'zebra|Lisbon|Likes tables|plain words' "$T/list.json"; then echo "::error::contents in the list"; exit 1; fi
