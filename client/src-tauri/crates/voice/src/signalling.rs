//! Local WebSocket proxy for LiveKit signalling with certificate pinning.
//!
//! The `livekit` SDK verifies the signalling TLS certificate against the OS
//! trust store and offers no hook for a pinned certificate. RosTalk servers use
//! a private CA (ADR 0001), so the SDK would reject them. The voice engine
//! therefore exposes the gateway through a loopback WebSocket proxy:
//!
//! ```text
//! livekit SDK ── ws://127.0.0.1:<port> ── proxy ── wss://host:7443/rtc (pinned)
//! ```
//!
//! The proxy verifies the SHA-256 of the server's leaf certificate against the
//! fingerprint from the invitation (ADR 0006), forwards the access token only
//! inside the TLS stream, and never logs the URL or the token. Media (ICE/DTLS)
//! does not pass through the proxy.
//!
//! TODO(security): unlike `stream_proxy`, this loopback listener has no
//! per-process token, so any local process (or a web page that scans loopback
//! ports) can use it as a relay to the pinned gateway. It injects no secret and
//! the gateway still requires the media token, which only the SDK sends to this
//! URL, so the practical exposure is low. Do not bolt a token onto the URL
//! without checking how the Rust SDK joins its signalling path: `room.connect`
//! appends `/rtc` (or `/rtc/v1`) to the base URL, so a naive `?pt=` query or a
//! path prefix can produce `…?pt=…/rtc` or a replaced path. Add the token as a
//! path segment only after a live handshake test against the pinned gateway,
//! and keep the local host `127.0.0.1`.

use std::error::Error as _;
use std::fmt;
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::error::{Error as WsError, TlsError};
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::http::Uri;
use tokio_tungstenite::tungstenite::ClientRequestBuilder;
use tokio_tungstenite::{accept_hdr_async, connect_async_tls_with_config, Connector};

use crate::error::VoiceError;

/// Limit of one gateway connection attempt: TCP, TLS and the WebSocket upgrade
/// together. It is shorter than the SDK's own 5 s `SIGNAL_CONNECT_TIMEOUT`, so
/// the proxy's classified failure wins over a generic SDK timeout and the
/// engine learns why the attempt failed (P40 A2).
pub const GATEWAY_CONNECT_TIMEOUT: Duration = Duration::from_secs(4);

/// Closed class of a failed gateway attempt.
///
/// This is the only gateway failure detail that leaves the proxy: it never
/// carries the URL, the token or the underlying error text, all of which can
/// contain credentials and end up in an exported client log (ADR 0006).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GatewayFailure {
    /// TCP or DNS failure: nothing listens on the address.
    Unreachable,
    /// The connection was not up within [`GATEWAY_CONNECT_TIMEOUT`]: a
    /// listener that accepts and never answers.
    Timeout,
    /// The leaf certificate no longer matches the pinned fingerprint.
    CertificateChanged,
    /// The gateway answered the upgrade with an HTTP status.
    Rejected(u16),
    /// Anything else, including a local configuration error.
    Other,
}

impl fmt::Display for GatewayFailure {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreachable => formatter.write_str("unreachable"),
            Self::Timeout => formatter.write_str("timeout"),
            Self::CertificateChanged => formatter.write_str("certificate changed"),
            Self::Rejected(status) => write!(formatter, "rejected status={status}"),
            Self::Other => formatter.write_str("other"),
        }
    }
}

/// Shared record of the last gateway failure.
///
/// One proxy serves one `Room::connect`, and the SDK opens one loopback
/// connection per join attempt; the engine reads the class of the last attempt
/// with [`SignallingProxy::take_failure`] after `Room::connect` failed.
#[derive(Debug, Default)]
struct GatewayDiag(Mutex<Option<GatewayFailure>>);

impl GatewayDiag {
    fn record(&self, failure: GatewayFailure) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = Some(failure);
        }
    }

    fn take(&self) -> Option<GatewayFailure> {
        self.0.lock().ok().and_then(|mut slot| slot.take())
    }
}

/// A running loopback proxy.
pub struct SignallingProxy {
    local_url: String,
    diag: Arc<GatewayDiag>,
    task: JoinHandle<()>,
}

impl SignallingProxy {
    /// Starts the proxy for one gateway URL and pinned leaf fingerprint.
    ///
    /// `gateway` is the URL from `MediaCredentials`, for example
    /// `wss://192.168.0.13:7443/rtc`; `fingerprint` is the lowercase hex
    /// SHA-256 of the server certificate from the invitation link.
    pub async fn start(gateway: &str, fingerprint: &str) -> Result<Self, VoiceError> {
        Self::start_with_timeout(gateway, fingerprint, GATEWAY_CONNECT_TIMEOUT).await
    }

    /// Starts the proxy with an explicit gateway connect timeout.
    ///
    /// The engine passes its [`crate::media_retry::MediaTuning`] value here; the
    /// tests shorten it to milliseconds.
    pub async fn start_with_timeout(
        gateway: &str,
        fingerprint: &str,
        timeout: Duration,
    ) -> Result<Self, VoiceError> {
        let target = parse_gateway(gateway)?;
        let expected = parse_fingerprint(fingerprint)?;
        let tls = pinned_tls_config(expected)?;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|error| VoiceError::Media(format!("signalling proxy bind: {error}")))?;
        let address = listener
            .local_addr()
            .map_err(|error| VoiceError::Media(format!("signalling proxy address: {error}")))?;
        let local_url = format!("ws://{address}");
        let diag = Arc::new(GatewayDiag::default());
        let task = tokio::spawn(accept_loop(listener, target, tls, diag.clone(), timeout));
        Ok(Self {
            local_url,
            diag,
            task,
        })
    }

    /// Loopback URL to hand to `Room::connect`.
    #[must_use]
    pub fn local_url(&self) -> &str {
        &self.local_url
    }

    /// Class of the last failed gateway attempt, cleared by the read.
    ///
    /// `None` when the gateway was reached: the SDK failure then has another
    /// cause and the classifier falls back to the `RoomError` variant.
    #[must_use]
    pub fn take_failure(&self) -> Option<GatewayFailure> {
        self.diag.take()
    }
}

impl Drop for SignallingProxy {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Gateway {
    /// `wss://host:port`.
    authority: String,
    /// Path of the gateway from `MediaCredentials`, normally `/rtc`.
    path: String,
}

fn parse_gateway(gateway: &str) -> Result<Gateway, VoiceError> {
    let url = url::Url::parse(gateway)
        .map_err(|error| VoiceError::Media(format!("invalid media URL: {error}")))?;
    if url.scheme() != "wss" {
        return Err(VoiceError::Media(
            "media signalling must use wss://".to_owned(),
        ));
    }
    let host = url
        .host_str()
        .ok_or_else(|| VoiceError::Media("media URL has no host".to_owned()))?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| VoiceError::Media("media URL has no port".to_owned()))?;
    let path = if url.path().is_empty() {
        "/rtc".to_owned()
    } else {
        url.path().trim_end_matches('/').to_owned()
    };
    // An IPv6 literal is bracketed in the authority; `host_str` may or may not
    // keep the brackets depending on the `url` version, so only add missing
    // ones. Without them `wss://2001:db8::1:7443` is ambiguous.
    let host = if host.starts_with('[') {
        host.to_owned()
    } else if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    Ok(Gateway {
        authority: format!("wss://{host}:{port}"),
        path,
    })
}

fn parse_fingerprint(fingerprint: &str) -> Result<[u8; 32], VoiceError> {
    let decoded = hex::decode(fingerprint.trim().replace([':', ' '], ""))
        .map_err(|_| VoiceError::Media("invalid certificate fingerprint".to_owned()))?;
    decoded
        .try_into()
        .map_err(|_| VoiceError::Media("invalid certificate fingerprint length".to_owned()))
}

async fn accept_loop(
    listener: TcpListener,
    gateway: Gateway,
    tls: Arc<rustls::ClientConfig>,
    diag: Arc<GatewayDiag>,
    timeout: Duration,
) {
    loop {
        let (socket, _) = match listener.accept().await {
            Ok(value) => value,
            Err(error) => {
                log::debug!("signalling proxy accept failed: {error}");
                continue;
            }
        };
        let gateway = Gateway {
            authority: gateway.authority.clone(),
            path: gateway.path.clone(),
        };
        let tls = tls.clone();
        let diag = diag.clone();
        tokio::spawn(async move {
            serve(socket, gateway, tls, timeout, diag).await;
        });
    }
}

/// What ended one loopback connection.
enum ServeError {
    /// The local WebSocket handshake never completed; not a gateway failure.
    Local,
    Gateway(GatewayFailure),
}

/// Serves one loopback connection and records a classified gateway failure.
///
/// One `warn` line per attempt and class, and it never contains the URL, the
/// token or the error text: the client diagnostics export includes this log.
async fn serve(
    socket: tokio::net::TcpStream,
    gateway: Gateway,
    tls: Arc<rustls::ClientConfig>,
    timeout: Duration,
    diag: Arc<GatewayDiag>,
) {
    match forward(socket, gateway, tls, timeout, &diag).await {
        Ok(()) => {}
        Err(ServeError::Local) => log::debug!("signalling proxy connection ended"),
        Err(ServeError::Gateway(failure)) => {
            log::warn!("signalling gateway: {failure}");
        }
    }
}

/// Records a gateway failure before the local socket is dropped, so the engine
/// cannot observe the closed transport before the class exists.
fn gateway_failure(diag: &GatewayDiag, failure: GatewayFailure) -> ServeError {
    diag.record(failure);
    ServeError::Gateway(failure)
}

#[allow(clippy::result_large_err)]
async fn forward(
    socket: tokio::net::TcpStream,
    gateway: Gateway,
    tls: Arc<rustls::ClientConfig>,
    timeout: Duration,
    diag: &GatewayDiag,
) -> Result<(), ServeError> {
    let captured: Arc<parking_lot_lite::Slot> = Arc::new(parking_lot_lite::Slot::default());
    let capture = captured.clone();
    // Dropping `client` on the error paths below shuts the loopback TCP
    // connection at once; the SDK then reports a closed transport instead of
    // waiting out its own 5 s connect timeout (P40 A2).
    let mut client = accept_hdr_async(socket, move |request: &Request, response: Response| {
        capture.set(CapturedRequest {
            query: request
                .uri()
                .query()
                .map(|value| value.to_owned())
                .unwrap_or_default(),
            headers: forwardable_headers(request),
        });
        Ok(response)
    })
    .await
    .map_err(|_| ServeError::Local)?;

    // The SDK may ask for `/rtc` or `/rtc/v1`; the embedded gateway serves only
    // the path from the credentials, so the proxy always uses that path and
    // forwards the query and the authentication header unchanged.
    let request = captured.take().unwrap_or_default();
    let mut target = format!("{}{}", gateway.authority, gateway.path);
    if !request.query.is_empty() {
        target.push('?');
        target.push_str(&request.query);
    }
    let uri: Uri = target
        .parse()
        .map_err(|_| gateway_failure(diag, GatewayFailure::Other))?;
    let mut builder = ClientRequestBuilder::new(uri);
    for (name, value) in request.headers {
        builder = builder.with_header(name, value);
    }
    let connected = tokio::time::timeout(
        timeout,
        connect_async_tls_with_config(builder, None, false, Some(Connector::Rustls(tls))),
    )
    .await;
    let (mut server, _) = match connected {
        Err(_) => return Err(gateway_failure(diag, GatewayFailure::Timeout)),
        Ok(Err(error)) => {
            // The error text can include the full target URL; it never reaches a
            // log. Only the closed class leaves this function.
            return Err(gateway_failure(diag, classify_gateway_error(&error)));
        }
        Ok(Ok(value)) => value,
    };

    pump(&mut client, &mut server).await;
    Ok(())
}

/// Classifies a failed gateway connect into the closed [`GatewayFailure`] set.
fn classify_gateway_error(error: &WsError) -> GatewayFailure {
    match error {
        WsError::Http(response) => GatewayFailure::Rejected(response.status().as_u16()),
        WsError::Io(error) if is_certificate_mismatch_io(error) => {
            GatewayFailure::CertificateChanged
        }
        WsError::Io(error) => match error.kind() {
            io::ErrorKind::ConnectionRefused
            | io::ErrorKind::NotFound
            | io::ErrorKind::HostUnreachable
            | io::ErrorKind::NetworkUnreachable
            | io::ErrorKind::AddrNotAvailable => GatewayFailure::Unreachable,
            io::ErrorKind::TimedOut => GatewayFailure::Timeout,
            _ => GatewayFailure::Other,
        },
        WsError::Tls(TlsError::Rustls(error)) if is_certificate_mismatch(error) => {
            GatewayFailure::CertificateChanged
        }
        _ => GatewayFailure::Other,
    }
}

/// Message the pinned verifier returns, so the classifier recognises our own
/// marker instead of parsing arbitrary error text.
const CERTIFICATE_MISMATCH: &str = "media certificate fingerprint mismatch";

fn is_certificate_mismatch(error: &rustls::Error) -> bool {
    matches!(error, rustls::Error::General(message) if message == CERTIFICATE_MISMATCH)
}

/// The rustls verifier error surfaces through `tokio-rustls` as an
/// `io::Error` that carries the original error.
fn is_certificate_mismatch_io(error: &io::Error) -> bool {
    let mut source: Option<&(dyn std::error::Error + 'static)> = error
        .get_ref()
        .map(|inner| inner as &(dyn std::error::Error + 'static))
        .or_else(|| error.source());
    while let Some(current) = source {
        if let Some(rustls_error) = current.downcast_ref::<rustls::Error>() {
            return is_certificate_mismatch(rustls_error);
        }
        source = current.source();
    }
    false
}

async fn pump<A, B>(
    client: &mut tokio_tungstenite::WebSocketStream<A>,
    server: &mut tokio_tungstenite::WebSocketStream<B>,
) where
    A: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    B: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    loop {
        tokio::select! {
            message = client.next() => {
                match message {
                    Some(Ok(message)) => {
                        let close = message.is_close();
                        if server.send(message).await.is_err() || close {
                            break;
                        }
                    }
                    _ => break,
                }
            }
            message = server.next() => {
                match message {
                    Some(Ok(message)) => {
                        let close = message.is_close();
                        if client.send(message).await.is_err() || close {
                            break;
                        }
                    }
                    _ => break,
                }
            }
        }
    }
    let _ = client.close(None).await;
    let _ = server.close(None).await;
}

/// Tiny once-slot without pulling another dependency into the crate.
mod parking_lot_lite {
    use std::sync::Mutex;

    use super::CapturedRequest;

    #[derive(Default)]
    pub struct Slot(Mutex<Option<CapturedRequest>>);

    impl Slot {
        pub fn set(&self, value: CapturedRequest) {
            if let Ok(mut guard) = self.0.lock() {
                *guard = Some(value);
            }
        }

        pub fn take(&self) -> Option<CapturedRequest> {
            self.0.lock().ok().and_then(|mut guard| guard.take())
        }
    }
}

/// What the proxy needs from the local handshake.
#[derive(Default)]
struct CapturedRequest {
    query: String,
    headers: Vec<(String, String)>,
}

/// Hop-by-hop and WebSocket handshake headers belong to tungstenite; the rest
/// (notably `Authorization: Bearer <token>`) must reach the gateway.
fn forwardable_headers(request: &Request) -> Vec<(String, String)> {
    const SKIPPED: &[&str] = &[
        "host",
        "connection",
        "upgrade",
        "sec-websocket-key",
        "sec-websocket-version",
        "sec-websocket-extensions",
        "sec-websocket-protocol",
        "sec-websocket-accept",
        "origin",
    ];
    request
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            let name = name.as_str();
            if SKIPPED.contains(&name.to_ascii_lowercase().as_str()) {
                return None;
            }
            value
                .to_str()
                .ok()
                .map(|value| (name.to_owned(), value.to_owned()))
        })
        .collect()
}

/// Certificate verifier that accepts exactly one leaf fingerprint.
#[derive(Debug)]
struct PinnedVerifier {
    expected: [u8; 32],
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for PinnedVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let digest = Sha256::digest(end_entity.as_ref());
        if digest.as_slice() == self.expected {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General(CERTIFICATE_MISMATCH.to_owned()))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            certificate,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            certificate,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn pinned_tls_config(expected: [u8; 32]) -> Result<Arc<rustls::ClientConfig>, VoiceError> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|error| VoiceError::Media(format!("TLS configuration: {error}")))?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(PinnedVerifier { expected, provider }))
        .with_no_client_auth();
    Ok(Arc::new(config))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fingerprint of a certificate the tests never present; the proxy only
    /// uses it when it reaches a TLS peer.
    const ANY_FINGERPRINT: &str =
        "0000000000000000000000000000000000000000000000000000000000000000";

    #[test]
    fn gateway_url_keeps_host_port_and_path() {
        let gateway = parse_gateway("wss://192.168.0.13:7443/rtc").expect("gateway");
        assert_eq!(gateway.authority, "wss://192.168.0.13:7443");
        assert_eq!(gateway.path, "/rtc");
    }

    #[test]
    fn gateway_url_brackets_an_ipv6_host() {
        let gateway = parse_gateway("wss://[2001:db8::1]:7443/rtc").expect("gateway");
        assert_eq!(gateway.authority, "wss://[2001:db8::1]:7443");
        assert_eq!(gateway.path, "/rtc");
    }

    #[test]
    fn plain_websocket_is_rejected() {
        assert!(parse_gateway("ws://192.168.0.13:7443/rtc").is_err());
    }

    #[test]
    fn fingerprint_accepts_colons_and_rejects_garbage() {
        let fingerprint = "6b:d0:8a:af:51:92:27:21:b7:24:95:09:89:b9:76:72:7a:4f:64:9e:2f:0d:56:64:9a:77:c7:fb:92:ea:ad:9c";
        let parsed = parse_fingerprint(fingerprint).expect("fingerprint");
        assert_eq!(parsed[0], 0x6b);
        assert!(parse_fingerprint("not-hex").is_err());
        assert!(parse_fingerprint("aabb").is_err());
    }

    #[test]
    fn authentication_header_is_forwarded_but_handshake_headers_are_not() {
        let request = tokio_tungstenite::tungstenite::http::Request::builder()
            .uri("/rtc/v1?access_token=ignored")
            .header("authorization", "Bearer token")
            .header("user-agent", "rostalk")
            .header("host", "127.0.0.1")
            .header("sec-websocket-key", "abc")
            .body(())
            .expect("request");
        let headers = forwardable_headers(&request);
        assert!(headers
            .iter()
            .any(|(name, value)| name == "authorization" && value == "Bearer token"));
        assert!(headers.iter().any(|(name, _)| name == "user-agent"));
        assert!(!headers.iter().any(|(name, _)| name == "host"));
        assert!(!headers.iter().any(|(name, _)| name == "sec-websocket-key"));
    }

    /// Starts the proxy, completes the local handshake so the proxy reaches
    /// the gateway, and returns the class it recorded.
    async fn recorded_failure(gateway: &str, timeout: Duration) -> GatewayFailure {
        let proxy = SignallingProxy::start_with_timeout(gateway, ANY_FINGERPRINT, timeout)
            .await
            .expect("proxy starts");
        // Keep the client open: the proxy pumps the loopback socket while it
        // tries the gateway.
        let _client = tokio_tungstenite::connect_async(proxy.local_url())
            .await
            .expect("local handshake");
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(failure) = proxy.take_failure() {
                return failure;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the proxy recorded no gateway failure"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    #[tokio::test]
    async fn a_port_without_a_listener_is_unreachable() {
        // Bind and immediately drop the listener: the port is free and nothing
        // answers on it. A host may take a second or two to refuse (a local
        // firewall drops the SYN first), so the timeout only has to be longer
        // than a refusal, not the plan's 4 s.
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("probe");
        let port = listener.local_addr().expect("address").port();
        drop(listener);
        let gateway = format!("wss://127.0.0.1:{port}/rtc");
        assert_eq!(
            recorded_failure(&gateway, Duration::from_secs(5)).await,
            GatewayFailure::Unreachable
        );
    }

    #[tokio::test]
    async fn a_listener_that_never_answers_times_out() {
        // A black hole: the listener accepts the TCP connection and never
        // reads or writes, so the TLS handshake never completes.
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("probe");
        let port = listener.local_addr().expect("address").port();
        let acceptor = tokio::spawn(async move {
            let mut held = Vec::new();
            loop {
                let Ok((socket, _)) = listener.accept().await else {
                    return;
                };
                held.push(socket);
            }
        });
        let gateway = format!("wss://127.0.0.1:{port}/rtc");
        let timeout = Duration::from_millis(150);
        let started = tokio::time::Instant::now();
        let failure = recorded_failure(&gateway, timeout).await;
        let elapsed = started.elapsed();
        acceptor.abort();
        assert_eq!(failure, GatewayFailure::Timeout);
        assert!(
            elapsed >= timeout,
            "the proxy gave up after {elapsed:?}, before its own timeout"
        );
        assert!(
            elapsed < Duration::from_secs(2),
            "the proxy waited for the SDK timeout instead of its own: {elapsed:?}"
        );
    }

    #[test]
    fn a_wrong_fingerprint_is_a_changed_certificate() {
        // Run the real pinned verifier with a fingerprint the certificate
        // cannot have, then pass its error through the production classifier.
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let verifier = PinnedVerifier {
            expected: [0u8; 32],
            provider,
        };
        let certificate = CertificateDer::from(vec![0x30, 0x82, 0x01, 0x00]);
        let name = ServerName::try_from("gateway.example").expect("server name");
        let error = verifier
            .verify_server_cert(&certificate, &[], &name, &[], UnixTime::now())
            .expect_err("the fingerprint does not match");
        assert!(is_certificate_mismatch(&error));
        assert_eq!(
            classify_gateway_error(&WsError::Io(io::Error::new(
                io::ErrorKind::InvalidData,
                error
            ))),
            GatewayFailure::CertificateChanged
        );
    }

    #[test]
    fn a_gateway_status_is_a_rejection() {
        let response = tokio_tungstenite::tungstenite::http::Response::builder()
            .status(503)
            .body(None)
            .expect("response");
        assert_eq!(
            classify_gateway_error(&WsError::Http(Box::new(response))),
            GatewayFailure::Rejected(503)
        );
    }

    #[tokio::test]
    async fn the_gateway_log_line_carries_no_url_host_or_token() {
        install_capture();
        // A silent listener gets the proxy to log within its short timeout,
        // whatever the host does with a closed port.
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("probe");
        let port = listener.local_addr().expect("address").port();
        let acceptor = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((socket, _)) = listener.accept().await {
                held.push(socket);
            }
        });
        // A token-shaped query proves the redaction: the URL never reaches a
        // log, only the class does.
        let gateway = format!("wss://127.0.0.1:{port}/rtc?access_token=eyJhbGciOiJube");
        let failure = recorded_failure(&gateway, Duration::from_millis(150)).await;
        acceptor.abort();
        assert_eq!(failure, GatewayFailure::Timeout);

        let records = captured();
        let gateway_lines: Vec<&String> = records
            .iter()
            .filter(|line| line.contains("signalling gateway"))
            .collect();
        assert!(
            !gateway_lines.is_empty(),
            "the gateway failure was not logged at warn"
        );
        for line in gateway_lines {
            assert!(!line.contains("wss://"), "URL leaked: {line}");
            assert!(!line.contains("ws://"), "URL leaked: {line}");
            assert!(!line.contains("127.0.0.1"), "host leaked: {line}");
            assert!(!line.contains("eyJ"), "token leaked: {line}");
        }
    }

    fn install_capture() {
        crate::test_log::install();
    }

    fn captured() -> Vec<String> {
        crate::test_log::lines()
    }
}
