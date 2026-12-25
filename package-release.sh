#!/usr/bin/env bash
# Prepare a release locally. Never push or upload as part of a build.
set -euo pipefail
cd -- "$(dirname -- "$0")"
root="$PWD"
out="$root/.forge/release-assets"
mkdir -p "$out"
build_updaters() (
  cd updater
  go test ./...
  go vet ./...
  for target in windows-amd64.exe linux-amd64 darwin-amd64 darwin-arm64; do
    os="${target%%-*}"
    arch="${target##*-}"
    CGO_ENABLED=0 GOOS="$os" GOARCH="${arch%.exe}" go build -trimpath -buildvcs=false \
      -ldflags="-s -w" -o "$out/Update-Forge-$target" .
  done
)
if [[ "${1:-}" == --updaters ]]; then
  build_updaters
  exit
fi
python3 -B verify.py
build_updaters
key="${FORGE_SIGNING_KEY:-${XDG_CONFIG_HOME:-$HOME/.config}/vultisig-forge/release.pem}"
pub="$root/updater/release.pub"
openssl pkey -in "$key" -pubout | cmp - "$pub"
archive="$(python3 -c 'import json; print(json.load(open("dist/release.json"))["archive"])')"
cp "dist/$archive" dist/{release.json,LICENSE.upstream,upstream.json} NOTICE "$out/"
cd "$out"
sign() {
  openssl pkeyutl -sign -inkey "$key" -rawin -in "$1" -out "$1.sig"
  openssl pkeyutl -verify -pubin -inkey "$pub" -rawin -in "$1" -sigfile "$1.sig"
}
sign release.json
sha256sum "$archive" release.json release.json.sig LICENSE.upstream upstream.json NOTICE \
  Update-Forge-{windows-amd64.exe,linux-amd64,darwin-amd64,darwin-arm64} > SHA256SUMS
sign SHA256SUMS
sha256sum -c SHA256SUMS
cd "$root/updater"
FORGE_TEST_RELEASE="$out" go test -count=1 -v ./...
