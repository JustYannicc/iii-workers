docker exec "$ENGINE_ID" node -e 'require("node:dns").lookup(process.argv[1], () => {})' "check-$RANDOM.claude.com.example.com"
