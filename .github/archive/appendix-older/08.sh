python3 -IBS "$builder" publish --stage "$OWNER/stage" --sha256 "$STAGE_SHA256" \
  --repository "$REPOSITORY" --output "$OWNER/release.tar.gz"
tar -xzOf "$OWNER/release.tar.gz" release.json
