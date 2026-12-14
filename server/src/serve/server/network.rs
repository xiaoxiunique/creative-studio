//! Advertise direct LAN routes and prove that a candidate is this daemon,
//! before the phone sends it a bearer token or terminal input.
use super::{is_authed, json_response, AppState};
use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    body::Body,
};
use serde_json::json;
use std::collections::HashMap;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::net::Ipv4Addr;

#[derive(Clone)]
pub(crate) struct NetworkDiscovery {
    host: String,
    port: u16,
    key: [u8; 32],
}

impl NetworkDiscovery {
    pub(crate) fn new(host: &str, port: u16) -> Self {
        let mut key = [0; 32];
        getrandom::getrandom(&mut key).expect("network discovery random key");
        Self {
            host: host.into(),
            port,
            key,
        }
    }

    fn server_id(&self) -> String {
        format!("{:x}", Sha256::digest(self.key))
    }

    fn local_urls(&self) -> Vec<String> {
        let mut addresses = local_ipv4_addresses();
        // A loopback-only or Tailscale-only listener has no usable LAN route.
        if self.host != "0.0.0.0" && self.host != "::" {
            addresses.retain(|ip| self.host == ip.to_string());
        }
        addresses.sort();
        addresses.dedup();
        addresses
            .into_iter()
            .take(8)
            .map(|ip| format!("http://{ip}:{}", self.port))
            .collect()
    }

    fn proof(&self, nonce: &str) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.key).expect("HMAC key");
        mac.update(nonce.as_bytes());
        hex(&mac.finalize().into_bytes())
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(unix)]
fn local_ipv4_addresses() -> Vec<Ipv4Addr> {
    let mut addresses = Vec::new();
    let mut head = std::ptr::null_mut();
    // getifaddrs returns a linked list owned until freeifaddrs; only read
    // sockaddr_in after checking the family and null pointer.
    unsafe {
        if libc::getifaddrs(&mut head) != 0 {
            return addresses;
        }
        let mut item = head;
        while !item.is_null() {
            let interface = &*item;
            let flags = interface.ifa_flags as i32;
            if !interface.ifa_addr.is_null()
                && flags & libc::IFF_UP != 0
                && flags & (libc::IFF_LOOPBACK | libc::IFF_POINTOPOINT) == 0
                && (*interface.ifa_addr).sa_family as i32 == libc::AF_INET
            {
                let address = &*(interface.ifa_addr as *const libc::sockaddr_in);
                let ip = Ipv4Addr::from(address.sin_addr.s_addr.to_ne_bytes());
                if ip.is_private() {
                    addresses.push(ip);
                }
            }
            item = interface.ifa_next;
        }
        libc::freeifaddrs(head);
    }
    addresses
}

#[cfg(not(unix))]
fn local_ipv4_addresses() -> Vec<Ipv4Addr> {
    Vec::new()
}

pub(crate) async fn api_network(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return json_response(StatusCode::UNAUTHORIZED, json!({"ok": false}));
    }
    let network = &state.network;
    no_store(json_response(
        StatusCode::OK,
        json!({
            "ok": true, "serverId": network.server_id(),
            "probeKey": hex(&network.key), "localUrls": network.local_urls(),
        }),
    ))
}

/// No authorization header is needed here. The reply contains only a proof
/// for a fresh nonce, never the key, host addresses, or session information.
pub(crate) async fn api_network_probe(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response<Body> {
    let Some(nonce) = query
        .get("nonce")
        .filter(|nonce| nonce.len() == 64 && nonce.bytes().all(|byte| byte.is_ascii_hexdigit()))
    else {
        return json_response(StatusCode::BAD_REQUEST, json!({"ok": false}));
    };
    no_store(json_response(
        StatusCode::OK,
        json!({
            "ok": true, "serverId": state.network.server_id(),
            "proof": state.network.proof(nonce),
        }),
    ))
}

fn no_store(mut response: Response<Body>) -> Response<Body> {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use axum::Router;

    fn state() -> AppState {
        AppState {
            token: "test-token".into(),
            network: NetworkDiscovery {
                host: "127.0.0.1".into(),
                port: 8787,
                key: [11; 32],
            },
        }
    }

    #[tokio::test]
    async fn discovery_requires_auth_but_probe_does_not() {
        let state = state();
        assert_eq!(
            api_network(
                State(state.clone()),
                HeaderMap::new(),
                Query(HashMap::new())
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
        let mut headers = HeaderMap::new();
        headers.insert(header::AUTHORIZATION, "Bearer test-token".parse().unwrap());
        let response = api_network(State(state.clone()), headers, Query(HashMap::new())).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let bytes = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        let info: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(info["localUrls"], json!([]));
        assert_eq!(info["probeKey"], hex(&[11; 32]));

        let nonce = "a".repeat(64);
        let response = api_network_probe(
            State(state.clone()),
            Query(HashMap::from([("nonce".into(), nonce.clone())])),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        let proof: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(proof["serverId"], info["serverId"]);
        assert_eq!(proof["proof"], state.network.proof(&nonce));
        assert!(proof.get("probeKey").is_none());
        assert_ne!(
            state.network.proof(&nonce),
            state.network.proof(&"b".repeat(64))
        );
    }

    #[tokio::test]
    async fn rejects_missing_or_malformed_nonce() {
        for nonce in ["", "short", &"z".repeat(64), &"a".repeat(65)] {
            let response = api_network_probe(
                State(state()),
                Query(HashMap::from([("nonce".into(), nonce.into())])),
            )
            .await;
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        }
    }

    #[test]
    fn different_daemons_have_different_proofs() {
        let first = NetworkDiscovery::new("0.0.0.0", 8787);
        let second = NetworkDiscovery::new("0.0.0.0", 8787);
        assert_ne!(first.server_id(), second.server_id());
        assert_ne!(first.proof(&"a".repeat(64)), second.proof(&"a".repeat(64)));
        assert!(NetworkDiscovery::new("100.100.100.100", 8787)
            .local_urls()
            .is_empty());
    }

    #[tokio::test]
    async fn real_http_discovery_and_probe_use_the_same_identity() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut state = state();
        state.network = NetworkDiscovery::new("0.0.0.0", port);
        let expected_id = state.network.server_id();
        let nonce = "a".repeat(64);
        let expected_proof = state.network.proof(&nonce);
        for url in state.network.local_urls() {
            assert!(url.ends_with(&format!(":{port}")));
        }
        let app = Router::new()
            .route("/api/network", get(api_network))
            .route("/api/network/probe", get(api_network_probe))
            .with_state(state);
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let base = format!("http://127.0.0.1:{port}");
        let info: serde_json::Value = client
            .get(format!("{base}/api/network"))
            .bearer_auth("test-token")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let proof: serde_json::Value = client
            .get(format!("{base}/api/network/probe?nonce={nonce}"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        task.abort();
        assert_eq!(info["serverId"], expected_id);
        assert_eq!(proof["serverId"], expected_id);
        assert_eq!(proof["proof"], expected_proof);
        assert!(proof.get("probeKey").is_none());
    }
}
