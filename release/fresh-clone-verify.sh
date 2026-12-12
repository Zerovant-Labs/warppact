#!/usr/bin/env sh
# E07-R clean-checkout replay verification (offline CI + local Yaci devnet only).
# Usage: sh release/fresh-clone-verify.sh [repo_url_or_path] [target_sha]
set -eu

REPO_SRC="${1:-https://github.com/Zerovant-Labs/warppact.git}"
TARGET_SHA="${2:-$(git rev-parse HEAD)}"

# Never forward Preprod credentials or live write authorization into fresh-clone verification.
unset WP_SMOKE_MODE WP_NETWORK BLOCKFROST_PROJECT_ID WP_OPERATOR_ENV WP_OWNER_KEY_FILE WP_DELEGATE_KEY_FILE WP_AGENT_TOKEN_FILE WP_PAIRING_FILE || true

WORKDIR="$(mktemp -d)"
cleanup() {
  if [ -d "$WORKDIR/warppact" ]; then
    (cd "$WORKDIR/warppact" && just -f devnet/Justfile clean >/dev/null 2>&1 || true)
  fi
  rm -rf "$WORKDIR"
}
trap cleanup EXIT INT TERM

echo "Cloning $REPO_SRC into $WORKDIR/warppact at $TARGET_SHA ..."
git clone "$REPO_SRC" "$WORKDIR/warppact"
cd "$WORKDIR/warppact"
git checkout --detach "$TARGET_SHA"

test "$(git rev-parse HEAD)" = "$TARGET_SHA"
git merge-base --is-ancestor 17559462a85b7fcbdba5f9c8489b6e06626edd64 HEAD
git merge-base --is-ancestor 7ede4872c89e1e12b5603587e29e62d782718950 HEAD

node tools/ownership/check.mjs --inventory
node tools/ownership/artifacts.mjs --check

if command -v gitleaks >/dev/null 2>&1; then
  gitleaks git --no-banner --redact .
else
  echo "gitleaks is missing on PATH" >&2
  exit 1
fi

npm ci --ignore-scripts
node tools/ownership/imports.mjs
just build
just test-on-chain
just test-foundation
just test-off-chain
node --test verification/E07/E07-T01.test.mjs verification/E07/E07-T02.test.mjs verification/E07/E07-D.test.mjs verification/E07/E07-Q.test.mjs verification/E07/E07-T03.test.mjs verification/E07/E07-R.test.mjs
CARDANO_INIT_REQUIRE_DEVNET=1 just test

test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$TARGET_SHA"
echo "FRESH_CLONE_REPLAY PASSED at $TARGET_SHA"
