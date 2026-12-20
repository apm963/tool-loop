#!/usr/bin/env bash
# Creates or updates the push relay (infra/relay.yaml) and uploads its code
# from relay/src. Optional: the app works without a relay. See docs/push-relay.md.
#
# Usage: infra/deploy-relay.sh            (uses the apm963 AWS profile)
#        AWS_PROFILE=other infra/deploy-relay.sh
#        ALERT_EMAIL=you@example.com infra/deploy-relay.sh   (adds busy and spend alerts;
#          the address is kept in the stack, not in this repository, and is remembered
#          by later runs)
set -euo pipefail

PROFILE="${AWS_PROFILE:-apm963}"
REGION="us-east-1"
STACK="${TOOLLOOP_RELAY_STACK:-toolloop-relay}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

(cd "$ROOT" && npm test -w relay)

OVERRIDES=()
[[ -n "${ALERT_EMAIL:-}" ]] && OVERRIDES+=("AlertEmail=$ALERT_EMAIL")
[[ -n "${APP_ORIGIN:-}" ]] && OVERRIDES+=("AppOrigin=$APP_ORIGIN")

aws cloudformation deploy --profile "$PROFILE" --region "$REGION" --stack-name "$STACK" \
  --template-file "$ROOT/infra/relay.yaml" --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
  --tags project=toolloop ${OVERRIDES[@]:+--parameter-overrides "${OVERRIDES[@]}"}

output() {
  aws cloudformation describe-stacks --profile "$PROFILE" --region "$REGION" --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
FUNCTION="$(output FunctionName)"
URL="$(output RelayUrl)"

# The function has no dependencies beyond its own three files and the Node.js runtime.
PACKAGE="$(mktemp -d)/relay.zip"
(cd "$ROOT/relay/src" && zip -q -X "$PACKAGE" index.mjs handler.mjs webpush.mjs)
aws lambda update-function-code --profile "$PROFILE" --region "$REGION" --function-name "$FUNCTION" \
  --zip-file "fileb://$PACKAGE" --query "LastModified" --output text
aws lambda wait function-updated --profile "$PROFILE" --region "$REGION" --function-name "$FUNCTION"
rm -f "$PACKAGE"

echo "Relay is at $URL"
echo "Its public key: $(curl -fsS "${URL}key")"
