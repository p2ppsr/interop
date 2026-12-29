# SPDX-License-Identifier: Apache-2.0
"""LAB_SELF_TEST_ONLY. Compile the two reviewed Rust request serializers."""
from hashlib import sha256
from pathlib import Path
import json
import subprocess
import sys

here = Path(__file__).resolve().parent
pins = json.loads((here / 'pins.json').read_bytes())
_, source, output = sys.argv
for profile in ('baseline', 'repair'):
    pin = pins[profile]
    dest = Path(output).resolve() / profile
    (dest / 'src').mkdir(parents=True)
    # Copyright HandCash, Apache-2.0. Keep its source in the scratch tree.
    paths = ['Cargo.toml', 'crates/handcash-bitcoin', 'crates/handcash-primitives',
             'crates/handcash-engine/src/send.rs', 'crates/handcash-app/src/messagebox.rs']
    archive = subprocess.check_output(['git', '-C', source, 'archive', pin['commit'],
                                       *['native-desktop/' + p for p in paths]])
    subprocess.run(['tar', '-xf', '-', '-C', dest, '--strip-components', '1'], input=archive, check=True)
    raw = (dest / paths[-1]).read_bytes()
    if sha256(raw).hexdigest() != pin['serializer']:
        raise ValueError('Unexpected messagebox.rs')
    lines = raw.decode().splitlines(keepends=True)

    def section(start, end):
        return ''.join(lines[start - 1:end])

    # Keep both variants on the original probe's manifest and lock.
    manifest = dest / 'Cargo.toml'
    workspace = manifest.read_text()
    manifest.write_text("""[workspace]
members = ["crates/handcash-primitives", "crates/handcash-bitcoin"]
""" + workspace[workspace.index('resolver = '):workspace.index('[package]')] + """[package]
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
""")
    (dest / 'Cargo.lock').write_bytes((here.parent / 'Cargo.lock').read_bytes())
    vendor = lines[0] + lines[32] + lines[35] + lines[37] + section(243, 445)
    if profile == 'baseline':
        vendor += section(2035, 2063) + section(2551, 2829)
        vendor += """
fn request(_: &SecretKeyBytes, recipient: &str, message_box: &str, body: &str,
           _: Option<&StoredPeerBrc29Notice>) -> Option<Vec<u8>> {
""" + section(1532, 1539) + '    Some(body_bytes)\n}\n'
    else:
        vendor += section(2074, 2102) + section(2590, 2868) + section(1524, 1556)
        vendor += 'use send_message_request as request;\n'
    vendor += next(line for line in (dest / paths[-2]).read_text().splitlines(True)
                   if line.startswith('pub const BRC29_PROTOCOL:'))
    (dest / 'src/handcash.rs').write_text(vendor)
    fixture = (here.parent.parent / 'peerpay-notice/peerpay.rs').read_text()
    fixture = fixture.replace('engine::general_purpose::STANDARD as B64, ', '')
    a = fixture.index('    let original: Value')
    b = fixture.index('    let parsed =', a)
    c = fixture.index('        "seal" =>', b)
    d = fixture.index('        _ => panic!', c)
    (dest / 'src/main.rs').write_text(fixture[:a] + """
    let deriver = KeyDeriver::new(root.clone());
    let send = |channel: &str, sealed: &str| -> Value {
        let bytes = request(&root, &peer, channel, sealed, Some(&notice)).unwrap();
        serde_json::from_slice(&bytes).unwrap()
    };
    let payment = || send("payment_inbox", &encrypt_peerpay_encrypted_message(&deriver, &peer, &body).unwrap());
    let primary = |beef| send("inbox", &seal_peer_message(
        &root, &peer, &build_brc29_payment_wire_body(&notice, beef), "2026-12-29T00:00:00Z"
    ).unwrap());
    json!({ "txid": txid, "payment": payment(), "retry": payment(),
            "primary": primary(Some(&bytes)), "lean": primary(None) })
}

fn read(root: SecretKeyBytes, sender: String, body: &str) -> Option<Value> {
    let inner = open_peer_message(&root, body, Some(&sender))
        .map(|(text, _)| text)
        .unwrap_or_else(|| body.to_string());
    let inner = decrypt_peerpay_encrypted_message(&KeyDeriver::new(root.clone()), &sender, &inner)
        .unwrap_or(inner);
""" + fixture[b:c] + """
        "read" => read(root, peer, input["body"].as_str().unwrap()).unwrap_or(Value::Null),
""" + fixture[d:])
    subprocess.run(['cargo', 'build', '--locked', '--target-dir', str(dest / 'target')],
                   cwd=dest, check=True)
