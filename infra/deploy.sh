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

(cd "$ROOT" && npm test && npm run build)

# Files under assets/ have a content hash in their name, so they can be cached
# forever. Uploaded first: a visitor mid-deploy never gets a page that refers
# to files not there yet.
aws s3 sync "$DIST/assets" "s3://$BUCKET/assets" --profile "$PROFILE" --region "$REGION" \
  --cache-control "public, max-age=31536000, immutable"

# Everything else keeps its name between releases (the page, the service
# worker, the manifest, icons), so browsers must check for a new copy each time.
aws s3 sync "$DIST" "s3://$BUCKET" --profile "$PROFILE" --region "$REGION" \
  --exclude "assets/*" --cache-control "no-cache" --delete

# Last, remove assets left over from previous releases.
aws s3 sync "$DIST/assets" "s3://$BUCKET/assets" --profile "$PROFILE" --region "$REGION" \
  --cache-control "public, max-age=31536000, immutable" --delete

aws cloudfront create-invalidation --profile "$PROFILE" --distribution-id "$DISTRIBUTION" --paths "/*" \
  --query "Invalidation.Id" --output text

echo "Published to $(output SiteUrl)"
