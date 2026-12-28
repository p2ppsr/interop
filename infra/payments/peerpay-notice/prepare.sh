#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Build the pinned HandCash payment notice functions and their real library dependencies.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dest=$1
repo=$2
revision=673c531717245c6e1b78a3f1bfcd883ca11c9f4c
mkdir -p "$dest"
test ! -e "$dest/Cargo.toml"
git -C "$repo" archive "$revision" native-desktop/Cargo.toml \
  native-desktop/crates/handcash-{bitcoin,primitives} \
  native-desktop/crates/handcash-app/src/messagebox.rs \
  native-desktop/crates/handcash-engine/src/send.rs | tar -x -C "$dest" --strip-components 1
src=$dest/crates/handcash-app/src/messagebox.rs
test "$(shasum -a 256 "$src" | cut -d' ' -f1)" = 39c3fd3e6fb376760e62c76eea80e28c19e4f27a7857e431a53e31d5579dd960
mkdir "$dest/src"
# Keep the upstream workspace package and dependency declarations, without the GUI targets.
{
  echo '[workspace]'
  echo 'members = ["crates/handcash-primitives", "crates/handcash-bitcoin"]'
  sed -n '/^resolver = /,/^\[package\]/p' "$dest/Cargo.toml"
  cat <<'TOML'
name="peerpay-notice"
version="0.1.0"
edition.workspace=true
license.workspace=true
publish=false
[dependencies]
handcash-primitives.workspace=true
handcash-bitcoin.workspace=true
base64.workspace=true
serde.workspace=true
serde_json.workspace=true
TOML
} > "$dest/driver.toml"
mv "$dest/driver.toml" "$dest/Cargo.toml"
# Copyright HandCash, Apache-2.0. Preserve the vendor routines unchanged.
{
  sed -n '1p;34p;37p;39p;219,374p;1942,1970p;2499,2664p' "$src"
  echo 'fn request(recipient: &str, message_box: &str, body: &str) -> Option<Vec<u8>> {'
  sed -n '1448,1455p' "$src"
  echo 'Some(body_bytes) }'
  grep '^pub const BRC29_PROTOCOL:' "$dest/crates/handcash-engine/src/send.rs"
} > "$dest/src/handcash.rs"
cp "$here/peerpay.rs" "$dest/src/main.rs"
cp "$here/Cargo.lock" "$dest/Cargo.lock"
cargo build --locked --manifest-path "$dest/Cargo.toml"
