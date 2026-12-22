// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Provisional Rust-side changes for synthetic payment notices.
// Each original has independent delivery keys in the two recipient boxes.
fn payment_request(
    root: &SecretKeyBytes,
    notice: &StoredPeerBrc29Notice,
    atomic: Option<&[u8]>,
    target: &str,
    created: &str,
) -> Option<Value> {
    let sender = root.public_key_hex().ok()?;
    let recipient = normalize_issuer_identity_key(&notice.recipient_identity_key)?;
    let txid = notice.txid.to_ascii_lowercase();
    if txid.len() != 64 || !txid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let id = serde_json::to_vec(&(
        "peerpay-notice-v1",
        sender,
        &recipient,
        &txid,
        notice.output_index,
        target,
    ))
    .ok()?;
    let body = match target {
        "inbox" => seal_peer_message(
            root,
            &recipient,
            &build_brc29_payment_wire_body(notice, atomic),
            created,
        )
        .ok()?,
        "payment_inbox" => {
            let inner = build_peerpay_wire_body(notice, atomic)?;
            let ciphertext = KeyDeriver::new(root.clone())
                .encrypt(
                    (1, "messagebox"),
                    "1",
                    Counterparty::PublicKeyHex(recipient.clone()),
                    inner.as_bytes(),
                )
                .ok()?;
            json!({"encryptedMessage": B64.encode(ciphertext)}).to_string()
        }
        _ => return None,
    };
    let mut packet: Value = serde_json::from_slice(&request(&recipient, target, &body)?).ok()?;
    packet["message"]["messageId"] = json!(encode_hex(&sha256(&id)));
    Some(packet)
}

// Bind decryption to the listed peer. Never fall through from a malformed
// ciphertext to alternate body fields. The primary retains its signed format.
fn read_payment(root: &SecretKeyBytes, sender: &str, body: &str) -> Option<String> {
    let value = serde_json::from_str::<Value>(body).ok()?;
    if let Some(encrypted) = value.get("encryptedMessage") {
        if value.as_object()?.len() != 1 {
            return None;
        }
        let bytes = B64.decode(encrypted.as_str()?).ok()?;
        let opened = KeyDeriver::new(root.clone())
            .decrypt(
                (1, "messagebox"),
                "1",
                Counterparty::PublicKeyHex(sender.into()),
                &bytes,
            )
            .ok()?;
        let text = String::from_utf8(opened).ok()?;
        let token = serde_json::from_str::<Value>(&text).ok()?;
        if let Some(nested) = token.get("customInstructions") {
            for field in ["derivationPrefix", "derivationSuffix"] {
                if nested.get(field)?.as_str()? != token.get(field)?.as_str()? {
                    return None;
                }
            }
        }
        return Some(text);
    }
    match open_peer_message(root, body, Some(sender))? {
        (inner, true) => Some(inner),
        _ => None,
    }
}

// A successful submission only proves relay acceptance of this one envelope.
fn relay_acceptance(request: &Value, status: u16, reply: &Value) -> bool {
    let Some(id) = request["message"]["messageId"].as_str() else {
        return false;
    };
    let Some(recipient) = request["message"]["recipient"].as_str() else {
        return false;
    };
    (200..300).contains(&status)
        && reply["status"] == "success"
        && reply["results"] == json!([{"messageId": id, "recipient": recipient}])
}
