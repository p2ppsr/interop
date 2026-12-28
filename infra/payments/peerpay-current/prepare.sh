#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Build the pinned HandCash payment notice functions and their real library dependencies.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dest=$1
repo=$2
revision=b3198c062b52daa92e96bfe62f04acf3bc650004
mkdir -p "$dest"
test ! -e "$dest/Cargo.toml"
git -C "$repo" archive "$revision" native-desktop/Cargo.toml \
  native-desktop/crates/handcash-{bitcoin,primitives} \
  native-desktop/crates/handcash-app/src/messagebox.rs \
  native-desktop/crates/handcash-engine/src/send.rs | tar -x -C "$dest" --strip-components 1
src=$dest/crates/handcash-app/src/messagebox.rs
test "$(shasum -a 256 "$src" | cut -d' ' -f1)" = b6dd313a255ff80714427cf97cda0fec420dad0a3dd09868946c5f6c621389ec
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
log.workspace=true
TOML
} > "$dest/driver.toml"
mv "$dest/driver.toml" "$dest/Cargo.toml"
# Copyright HandCash, Apache-2.0. Preserve the vendor routines unchanged.
{
  sed -n '1p;33p;36p;38p;244,446p;2014,2042p;2573,2808p' "$src"
  echo 'fn request(recipient: &str, message_box: &str, body: &str) -> Option<Vec<u8>> {'
  sed -n '1520,1527p' "$src"
  echo 'Some(body_bytes) }'
  grep '^pub const BRC29_PROTOCOL:' "$dest/crates/handcash-engine/src/send.rs"
} > "$dest/src/handcash.rs"
python3 - "$here/../peerpay-notice/peerpay.rs" "$dest/src/main.rs" <<'PYEND'
from pathlib import Path
import sys
source = Path(sys.argv[1]).read_text().replace("engine::general_purpose::STANDARD as B64, ", "")
a = source.index('    let original: Value')
b = source.index('fn read(', a)
c = source.index('    let parsed =', b)
d = source.index('        "seal" =>', c)
e = source.index('        _ => panic!', d)
Path(sys.argv[2]).write_text(source[:a] + """
    let encrypted = encrypt_peerpay_encrypted_message(&KeyDeriver::new(root), &peer, &body).unwrap();
    let wire: Value = serde_json::from_slice(&request(&peer, "payment_inbox", &encrypted).unwrap()).unwrap();
    json!({ "request": wire, "txid": txid })
}

fn read(root: SecretKeyBytes, sender: String, body: &str) -> Option<Value> {
    let inner = open_peer_message(&root, body, Some(&sender))
        .map(|(text, _)| text)
        .unwrap_or_else(|| body.to_string());
    let inner = decrypt_peerpay_encrypted_message(&KeyDeriver::new(root.clone()), &sender, &inner)
        .unwrap_or(inner);
""" + source[c:d] + """
        "read" => read(root, peer, input["body"].as_str().unwrap()).unwrap_or(Value::Null),
""" + source[e:])
PYEND
cp "$here/Cargo.lock" "$dest/Cargo.lock"
cargo build --locked --manifest-path "$dest/Cargo.toml"
