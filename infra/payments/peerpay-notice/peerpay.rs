// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Fixture keys and transactions are public and synthetic.
// The recipient signs a local descendant. No network or wallet store is used.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use handcash_bitcoin::{
    beef::Beef,
    issuer::normalize_issuer_identity_key,
    signer::{build_and_sign_p2pkh_tx, p2pkh_locking_script_from_pubkey, SigningInputSpec},
    tx::{Transaction, TxOutput},
};
use handcash_primitives::{
    encoding::{decode_hex, encode_hex, sha256},
    keys::{
        brc78_decrypt, brc78_encrypt, sign_ecdsa_der, verify_ecdsa_der, Counterparty, KeyDeriver,
        SecretKeyBytes,
    },
};
use serde_json::{json, Value};

include!("handcash.rs");

fn script(key: &SecretKeyBytes) -> Vec<u8> {
    p2pkh_locking_script_from_pubkey(&key.public_key_compressed().unwrap())
}

fn spend(tx: &Transaction, index: u32, key: SecretKeyBytes, outputs: Vec<TxOutput>) -> Transaction {
    let output = &tx.outputs[index as usize];
    assert_eq!(output.locking_script, script(&key));
    let input = SigningInputSpec {
        prev_txid: tx.txid_hex().unwrap(),
        prev_vout: index,
        satoshis: output.satoshis,
        locking_script: output.locking_script.clone(),
        privkey: key,
    };
    build_and_sign_p2pkh_tx(&[input], outputs, None, 1)
        .unwrap()
        .0
}

fn build(root: SecretKeyBytes, peer: String) -> Value {
    let prefix = "AQID";
    let suffix = "BAUG";
    let public = KeyDeriver::new(root.clone())
        .derive_public_key(
            BRC29_PROTOCOL,
            &format!("{prefix} {suffix}"),
            Counterparty::PublicKeyHex(peer.clone()),
            false,
        )
        .unwrap();
    let funding = Transaction {
        version: 1,
        inputs: vec![],
        lock_time: 0,
        outputs: vec![TxOutput {
            satoshis: 800,
            locking_script: script(&root),
        }],
    };
    // The payment is output 1. Output 0 deliberately holds change.
    let tx = spend(
        &funding,
        0,
        root.clone(),
        vec![
            TxOutput {
                satoshis: 68,
                locking_script: script(&root),
            },
            TxOutput {
                satoshis: 731,
                locking_script: p2pkh_locking_script_from_pubkey(&public),
            },
        ],
    );
    let mut beef = Beef::default();
    beef.merge_raw_tx(&funding.to_bytes().unwrap()).unwrap();
    let txid = beef.merge_raw_tx(&tx.to_bytes().unwrap()).unwrap();
    let bytes = beef.to_atomic_bytes(&txid).unwrap();
    let notice: StoredPeerBrc29Notice = serde_json::from_value(json!({
        "txid": txid, "outputIndex": 1, "satoshis": 731, "recipientIdentityKey": peer,
        "derivationPrefix": prefix, "derivationSuffix": suffix, "status": "pending", "createdAtMs": 0
    })).unwrap();
    let body = build_peerpay_wire_body(&notice, Some(&bytes)).unwrap();
    let original: Value =
        serde_json::from_slice(&request(&peer, "payment_inbox", &body).unwrap()).unwrap();
    // Only request serialization is under test for the primary inbox.
    let primary: Value =
        serde_json::from_slice(&request(&peer, "inbox", "fixture").unwrap()).unwrap();
    // Provisional transport control only. The pinned application does not apply
    // BRC-2 to this second post, or attach a message ID.
    let ciphertext = KeyDeriver::new(root)
        .encrypt(
            (1, "messagebox"),
            "1",
            Counterparty::PublicKeyHex(peer),
            body.as_bytes(),
        )
        .unwrap();
    json!({
        "request": original, "primary":primary, "txid":txid, "encrypted": { "encryptedMessage": B64.encode(ciphertext) },
        "atLimit": build_peerpay_wire_body(&notice, Some(&vec![0;160_000])).is_some(),
        "aboveLimit": build_peerpay_wire_body(&notice, Some(&vec![0;160_001])).is_some(),
    })
}

fn read(root: SecretKeyBytes, sender: String, body: &str, bridge: bool) -> Option<Value> {
    let inner = if bridge {
        // Provisional vendor-side control. Decrypt with the vendor's own
        // primitives and the authenticated sender, with no plaintext fallback.
        let envelope: Value = serde_json::from_str(body).ok()?;
        let ct = B64
            .decode(envelope.get("encryptedMessage")?.as_str()?)
            .ok()?;
        let bytes = KeyDeriver::new(root.clone())
            .decrypt(
                (1, "messagebox"),
                "1",
                Counterparty::PublicKeyHex(sender.clone()),
                &ct,
            )
            .ok()?;
        String::from_utf8(bytes).ok()?
    } else {
        open_peer_message(&root, body, Some(&sender))
            .map(|p| p.0)
            .unwrap_or_else(|| body.to_string())
    };
    let parsed =
        parse_inbound_peerpay_payment(&inner).or_else(|| parse_inbound_brc29_payment(&inner))?;
    let beef = Beef::from_bytes(parsed.beef_bytes.as_ref()?).ok()?;
    let tx = beef.find_tx(&parsed.txid)?;
    let index = parsed.output_index;
    let actual = tx.outputs.get(index as usize)?;
    let key = KeyDeriver::new(root.clone())
        .derive_private_key(
            BRC29_PROTOCOL,
            &format!("{} {}", parsed.derivation_prefix, parsed.derivation_suffix),
            Counterparty::PublicKeyHex(sender),
        )
        .ok()?;
    // Independent observer requires the declared output and amount to match.
    if actual.locking_script != script(&key) || Some(actual.satoshis) != parsed.satoshis {
        return None;
    }
    let child = spend(
        tx,
        index,
        key,
        vec![TxOutput {
            satoshis: actual.satoshis.checked_sub(1)?,
            locking_script: script(&root),
        }],
    );
    Some(
        json!({"txid": parsed.txid, "outputIndex": index, "amount":actual.satoshis,
        "child":encode_hex(&child.to_bytes().unwrap())}),
    )
}

fn main() {
    let input: Value = serde_json::from_reader(std::io::stdin()).unwrap();
    let root = SecretKeyBytes::from_hex(input["fixture"].as_str().unwrap()).unwrap();
    let peer = input["peer"].as_str().unwrap().to_owned();
    let answer = match input["operation"].as_str().unwrap() {
        "build" => build(root, peer),
        "seal" => json!(seal_peer_message(
            &root,
            &peer,
            input["body"].as_str().unwrap(),
            "2026-12-22T00:00:00Z"
        )
        .unwrap()),
        mode @ ("read" | "bridge") => read(
            root,
            peer,
            input["body"].as_str().unwrap(),
            mode == "bridge",
        )
        .unwrap_or(Value::Null),
        _ => panic!("unknown laboratory operation"),
    };
    println!("{answer}");
}
