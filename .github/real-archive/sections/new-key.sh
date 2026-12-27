AUTH_KEY_FILE="$KEYS/tailscale-key"
export III_CALL_DEFAULTS="$(node -p 'JSON.stringify({default:{"secrets::set":{name:"OFFICE_ROUTE_AUTH_KEY",value:require("fs").readFileSync(process.argv[1],"utf8").trim(),consumers:["tailscale"]}}})' "$AUTH_KEY_FILE")"
docker exec --env III_CALL_DEFAULTS "$ENGINE_ID" iii --no-update-check call secrets::set \
  --engine ws://127.0.0.1:39869 --no-follow
unset III_CALL_DEFAULTS
