#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Build a distinct probe without changing the original probe or the vendor checkout.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dest=$1
bash "$here/../peerpay-notice/prepare.sh" "$dest" "$2"
src=$dest/crates/handcash-app/src/messagebox.rs
sed -n '2456,2497p' "$src" >> "$dest/src/handcash.rs"
cp "$here/payment.rs" "$dest/src/payment.rs"
python3 - "$dest/src/main.rs" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
s = p.read_text()
a = s.index('    let body = build_peerpay_wire_body')
b = s.index('    let parsed =\n', a)
s = s[:a] + '''
    let limit = vec![0; 160_001];
    let send = |target, bytes: Option<&[u8]>| payment_request(
        &root, &notice, bytes, target, "2026-12-22T00:00:00Z");
    json!({
        "request": send("payment_inbox", Some(&bytes)),
        "primary": send("inbox", Some(&bytes)),
        "txid": txid,
        "atLimit": send("payment_inbox", Some(&limit[..160_000])).is_some(),
        "aboveLimit": send("payment_inbox", Some(&limit)).is_some(),
        "absent": send("payment_inbox", None).is_some()
    })
}

include!("payment.rs");
fn read(root: SecretKeyBytes, sender: String, body: &str) -> Option<Value> {
    let inner = read_payment(&root, &sender, body)?;
''' + s[b:]
a = s.index('        "seal" =>')
b = s.index('        _ => panic!', a)
s = s[:a] + '''
        "read" => read(root, peer, input["body"].as_str().unwrap()).unwrap_or(Value::Null),
        "accepted" => {
            let wire: Value = serde_json::from_str(input["body"].as_str().unwrap()).unwrap();
            json!(relay_acceptance(&wire["request"], wire["status"].as_u64().unwrap().try_into().unwrap(), &wire["reply"]))
        }
''' + s[b:]
p.write_text(s)
PY
cargo build --locked --manifest-path "$dest/Cargo.toml"
