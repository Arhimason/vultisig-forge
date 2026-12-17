#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
if [[ "$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || true)" != 24 ]]; then
  nvm_root="${NVM_DIR:-$HOME/.nvm}"
  node24="$(find "$nvm_root/versions/node" -maxdepth 1 -name 'v24.*' -type d 2>/dev/null | sort -V | tail -1 || true)"
  if [[ -n "$node24" ]]; then export PATH="$node24/bin:$PATH"; fi
fi
exec python3 -B forge.py "$@"
