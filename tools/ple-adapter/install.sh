#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
entry=${1:?Provide the staged PLE source directory.}
commit=${2:?Provide the expected Mutiny commit.}
[[ $commit =~ ^[[:xdigit:]]{40}$ ]] || { printf 'Expected a full Mutiny commit SHA.\n' >&2; exit 2; }
mutiny=/opt/harness/mutiny
git init -q "$mutiny"
git -C "$mutiny" fetch --depth 1 https://github.com/permitzip/mutinybim.git "$commit"
git -C "$mutiny" -c advice.detachedHead=false checkout -q --detach FETCH_HEAD
[[ $(git -C "$mutiny" rev-parse HEAD) == "$commit" ]]
npm --prefix "$mutiny" ci --no-audit --no-fund
npm --prefix "$entry" ci --omit=dev --no-audit --no-fund
printf '%s\n' "$commit" > "$mutiny/.ple-installed-revision"
node "$mutiny/packages/bim-cli/bin/mutiny.mjs" examples --json >/dev/null
