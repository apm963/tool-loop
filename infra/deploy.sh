#!/usr/bin/env bash
# Builds the app and publishes it to the hosting stack (infra/hosting.yaml).
# Usage: infra/deploy.sh            (uses the apm963 AWS profile)
#        AWS_PROFILE=other infra/deploy.sh
set -euo pipefail

PROFILE="${AWS_PROFILE:-apm963}"
REGION="us-east-1"
STACK="${TOOLLOOP_STACK:-toolloop-hosting}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/app/dist"

output() {
  aws cloudformation describe-stacks --profile "$PROFILE" --region "$REGION" --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}

BUCKET="$(output SiteBucketName)"
DISTRIBUTION="$(output DistributionId)"
if [[ -z "$BUCKET" || -z "$DISTRIBUTION" ]]; then
  echo "Stack $STACK has no outputs yet. Is it fully created?" >&2
  exit 1
fi

# If a push relay has been deployed (infra/deploy-relay.sh), build the app to use it.
# Otherwise this is the purely peer-to-peer build. See docs/push-relay.md.
RELAY_STACK="${TOOLLOOP_RELAY_STACK:-toolloop-relay}"
RELAY_URL="$(aws cloudformation describe-stacks --profile "$PROFILE" --region "$REGION" --stack-name "$RELAY_STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='RelayUrl'].OutputValue" --output text 2>/dev/null || true)"
if [[ -n "$RELAY_URL" && "$RELAY_URL" != "None" ]]; then
  export VITE_PUSH_RELAY_URL="$RELAY_URL"
  echo "Building with the push relay at $RELAY_URL"
else
  unset VITE_PUSH_RELAY_URL
  echo "Building without a push relay (peer-to-peer only)"
fi

# The official site includes the on-device label reader (DECISIONS.md, 63).
# TOOLLOOP_LABEL_READER=0 builds without it.
if [[ "${TOOLLOOP_LABEL_READER:-1}" != "0" ]]; then
  export VITE_LABEL_READER=1
  echo "Building with the label reader"
else
  unset VITE_LABEL_READER
  echo "Building without the label reader"
fi

(cd "$ROOT" && npm test && npm run build)

# Files under assets/ have a content hash in their name, so they can be cached
# forever. Uploaded first: a visitor mid-deploy never gets a page that refers
# to files not there yet.
aws s3 sync "$DIST/assets" "s3://$BUCKET/assets" --profile "$PROFILE" --region "$REGION" \
  --cache-control "public, max-age=31536000, immutable"

# Everything else keeps its name between releases (the page, the service
# worker, the manifest, icons), so browsers must check for a new copy each time.
aws s3 sync "$DIST" "s3://$BUCKET" --profile "$PROFILE" --region "$REGION" \
  --exclude "assets/*" --exclude "ocr/*" --cache-control "no-cache" --delete

# The label reader's models and runtime are large, and CloudFront compresses nothing
# over 10 MB, so they are stored already compressed. Every browser that can run them
# accepts gzip. The app keeps its own copy after first use, so "no-cache" costs little.
if [[ -d "$DIST/ocr" ]]; then
  PACKED="$(mktemp -d)"
  for FILE in "$DIST"/ocr/*; do
    NAME="$(basename "$FILE")"
    case "$NAME" in
      *.wasm) TYPE="application/wasm" ;;
      *.mjs) TYPE="text/javascript" ;;
      *.txt) TYPE="text/plain; charset=utf-8" ;;
      *) TYPE="application/octet-stream" ;;
    esac
    gzip -9 -c "$FILE" > "$PACKED/$NAME"
    aws s3 cp "$PACKED/$NAME" "s3://$BUCKET/ocr/$NAME" --profile "$PROFILE" --region "$REGION" \
      --content-type "$TYPE" --content-encoding gzip --cache-control "no-cache" --only-show-errors
  done
  rm -rf "$PACKED"
else
  aws s3 rm "s3://$BUCKET/ocr/" --recursive --profile "$PROFILE" --region "$REGION" --only-show-errors
fi

# Last, remove assets left over from previous releases.
aws s3 sync "$DIST/assets" "s3://$BUCKET/assets" --profile "$PROFILE" --region "$REGION" \
  --cache-control "public, max-age=31536000, immutable" --delete

aws cloudfront create-invalidation --profile "$PROFILE" --distribution-id "$DISTRIBUTION" --paths "/*" \
  --query "Invalidation.Id" --output text

echo "Published to $(output SiteUrl)"
