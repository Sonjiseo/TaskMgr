//! PC끼리 직접 통신하는 부분. Tauri에 의존하지 않으므로 어디서든 시험할 수 있다.
//!
//! 모든 PC가 자체 서명 인증서를 하나씩 갖고, 상대는 인증서 지문으로 구별한다.
//! 이 앱은 접속 가능 여부만 확인하므로 일정 데이터나 토큰은 다루지 않는다.

use std::{
    fs, io,
    net::{IpAddr, SocketAddr, TcpListener},
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    extract::{ConnectInfo, Query, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use http_body_util::{BodyExt, Empty, Limited};
use hyper::body::Bytes;
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{ring, verify_tls12_signature, verify_tls13_signature, CryptoProvider},
    pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime},
    ClientConfig, DigitallySignedStruct, ServerConfig, SignatureScheme,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{net::TcpStream, sync::Semaphore, time::timeout};

pub const DEFAULT_PORT: u16 = 47810;
const APP: &str = "calendar-check";
const STEP: Duration = Duration::from_secs(4);
const MAX_BODY: usize = 64 * 1024;

/// ring은 양자 내성 암호가 없어 권장되지 않는다고 표시되지만, 사내망 점검에는 충분하고
/// 대안인 aws-lc-rs는 Windows에서 추가 빌드 도구가 필요하다.
#[allow(deprecated)]
fn provider() -> Arc<CryptoProvider> {
    Arc::new(ring::default_provider())
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 이 PC의 인증서와 개인 키. 처음 실행할 때 만들고 이후에는 그대로 쓴다.
pub struct Identity {
    cert: Vec<u8>,
    key: Vec<u8>,
}

impl Identity {
    pub fn load_or_create(dir: &Path) -> io::Result<Self> {
        let (cert_path, key_path) = (dir.join("cert.der"), dir.join("key.der"));
        if let (Ok(cert), Ok(key)) = (fs::read(&cert_path), fs::read(&key_path)) {
            return Ok(Self { cert, key });
        }
        fs::create_dir_all(dir)?;
        let made = rcgen::generate_simple_self_signed(vec![format!("{APP}.local")])
            .map_err(io::Error::other)?;
        let id = Self {
            cert: made.cert.der().to_vec(),
            key: made.signing_key.serialize_der(),
        };
        fs::write(cert_path, &id.cert)?;
        fs::write(key_path, &id.key)?;
        Ok(id)
    }

    pub fn fingerprint(&self) -> String {
        hex(&Sha256::digest(&self.cert))
    }

    fn server_config(&self) -> Result<ServerConfig, rustls::Error> {
        let key = PrivateKeyDer::from(PrivatePkcs8KeyDer::from(self.key.clone()));
        let mut config = ServerConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(vec![CertificateDer::from(self.cert.clone())], key)?;
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(config)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Hello {
    pub app: String,
    pub version: String,
    pub name: String,
}

impl Hello {
    pub fn local() -> Self {
        Self {
            app: APP.into(),
            version: env!("CARGO_PKG_VERSION").into(),
            name: gethostname::gethostname().to_string_lossy().into_owned(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Reached {
    pub addr: String,
    pub hello: Hello,
    pub fingerprint: String,
    /// TCP 연결부터 응답을 받을 때까지 걸린 시간
    pub ms: u64,
}

/// 실패 원인. 화면에서 사용자에게 무엇을 확인할지 알려 주는 데 쓴다.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Fail {
    /// 주소를 찾을 수 없음
    Name,
    /// 응답이 없음. 방화벽이 막거나 PC가 꺼져 있을 때 나타난다
    Timeout,
    /// PC는 응답했지만 포트가 닫혀 있음. 앱이 꺼져 있을 때 나타난다
    Refused,
    /// 네트워크 경로가 없음
    Unreachable,
    /// 연결은 됐지만 이 앱의 응답이 아님
    Protocol,
    /// 전에 본 인증서와 다름
    Changed,
}

/// 응답한 상대의 접속 결과. JSON에서는 `{"ok":…}` 또는 `{"fail":…}`이 된다.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Ok(Reached),
    Fail(Fail),
}

impl From<Result<Reached, Fail>> for Outcome {
    fn from(r: Result<Reached, Fail>) -> Self {
        r.map_or_else(Self::Fail, Self::Ok)
    }
}

// ---------- 서버 ----------

type OnRequest = Arc<dyn Fn(IpAddr, &'static str) + Send + Sync>;

#[derive(Clone)]
struct App {
    hello: Hello,
    on_request: OnRequest,
    reverse: Arc<Semaphore>,
}

#[derive(Deserialize)]
struct ReversePort {
    port: u16,
}

/// 포트를 열고 요청을 받기 시작한다. 포트를 열지 못하면 바로 오류를 돌려준다.
pub fn serve(
    id: &Identity,
    addr: SocketAddr,
    on_request: OnRequest,
) -> io::Result<(
    SocketAddr,
    impl std::future::Future<Output = io::Result<()>>,
)> {
    let listener = TcpListener::bind(addr)?;
    listener.set_nonblocking(true)?;
    let local = listener.local_addr()?;
    let tls = axum_server::tls_rustls::RustlsConfig::from_config(Arc::new(
        id.server_config().map_err(io::Error::other)?,
    ));
    let app = Router::new()
        .route("/v1/hello", get(hello))
        .route("/v1/reverse", get(reverse))
        .with_state(App {
            hello: Hello::local(),
            on_request,
            reverse: Arc::new(Semaphore::new(4)),
        });
    Ok((local, async move {
        axum_server::from_tcp_rustls(listener, tls)?
            .serve(app.into_make_service_with_connect_info::<SocketAddr>())
            .await
    }))
}

async fn hello(ConnectInfo(from): ConnectInfo<SocketAddr>, State(app): State<App>) -> Json<Hello> {
    (app.on_request)(from.ip(), "hello");
    Json(app.hello)
}

/// 요청한 PC로 거꾸로 접속해 본다. 다른 주소는 지정할 수 없으므로 중계에 악용되지 않는다.
async fn reverse(
    ConnectInfo(from): ConnectInfo<SocketAddr>,
    State(app): State<App>,
    Query(q): Query<ReversePort>,
) -> Result<Json<Outcome>, StatusCode> {
    let _permit = app
        .reverse
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    (app.on_request)(from.ip(), "reverse");
    let back = SocketAddr::new(from.ip(), q.port);
    Ok(Json(reach(back, None).await.into()))
}

// ---------- 클라이언트 ----------

/// 자체 서명 인증서를 받아들이되, 상대가 그 인증서의 개인 키를 실제로 가졌는지는 검증한다.
/// 누구의 인증서인지는 연결한 뒤 지문으로 판단한다.
#[derive(Debug)]
struct AnyCert(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyCert {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

/// `10.20.3.41`, `10.20.3.41:47810`, `PC-NAME` 형식의 주소를 찾는다.
pub async fn resolve(input: &str) -> Result<SocketAddr, Fail> {
    let input = input.trim();
    if input.is_empty() || input.contains(['/', ' ', '@']) {
        return Err(Fail::Name);
    }
    let target = if input.contains(':') {
        input.to_owned()
    } else {
        format!("{input}:{DEFAULT_PORT}")
    };
    let found = timeout(STEP, tokio::net::lookup_host(target))
        .await
        .map_err(|_| Fail::Name)?
        .map_err(|_| Fail::Name)?;
    // 서버가 IPv4로만 받으므로 IPv4 주소를 고른다
    found
        .into_iter()
        .find(SocketAddr::is_ipv4)
        .ok_or(Fail::Name)
}

/// 상대에게 접속해 인사를 주고받는다. `pinned`가 있으면 인증서 지문이 같아야 한다.
pub async fn reach(addr: SocketAddr, pinned: Option<&str>) -> Result<Reached, Fail> {
    let started = Instant::now();
    let (hello, fingerprint) = get_json(addr, "/v1/hello", pinned, STEP).await?;
    let hello: Hello = hello;
    if hello.app != APP {
        return Err(Fail::Protocol);
    }
    Ok(Reached {
        addr: addr.to_string(),
        hello,
        fingerprint,
        ms: started.elapsed().as_millis() as u64,
    })
}

/// 상대에게 이 PC로 거꾸로 접속해 보라고 요청한다.
pub async fn reach_back(addr: SocketAddr, my_port: u16, pinned: &str) -> Result<Reached, Fail> {
    // 상대가 시간 초과까지 기다릴 수 있으므로 넉넉하게 기다린다
    let path = format!("/v1/reverse?port={my_port}");
    match get_json(addr, &path, Some(pinned), STEP * 4).await?.0 {
        Outcome::Ok(r) => Ok(r),
        Outcome::Fail(f) => Err(f),
    }
}

async fn get_json<T: serde::de::DeserializeOwned>(
    addr: SocketAddr,
    path: &str,
    pinned: Option<&str>,
    wait: Duration,
) -> Result<(T, String), Fail> {
    let tcp = timeout(STEP, TcpStream::connect(addr))
        .await
        .map_err(|_| Fail::Timeout)?
        .map_err(|e| match e.kind() {
            io::ErrorKind::ConnectionRefused => Fail::Refused,
            io::ErrorKind::TimedOut => Fail::Timeout,
            _ => Fail::Unreachable,
        })?;

    let provider = provider();
    let config = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|_| Fail::Protocol)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AnyCert(provider)))
        .with_no_client_auth();
    let name = ServerName::try_from(format!("{APP}.local")).map_err(|_| Fail::Protocol)?;
    let tls = timeout(
        STEP,
        tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, tcp),
    )
    .await
    .map_err(|_| Fail::Timeout)?
    .map_err(|_| Fail::Protocol)?;

    // 요청을 보내기 전에 상대가 맞는지 먼저 확인한다
    let cert = tls.get_ref().1.peer_certificates().and_then(|c| c.first());
    let fingerprint = hex(&Sha256::digest(cert.ok_or(Fail::Protocol)?));
    if pinned.is_some_and(|p| p != fingerprint) {
        return Err(Fail::Changed);
    }

    let body = timeout(wait, async {
        let io = hyper_util::rt::TokioIo::new(tls);
        let (mut send, conn) = hyper::client::conn::http1::handshake(io).await.ok()?;
        let conn = tokio::spawn(conn);
        let req = hyper::Request::get(path)
            .header("host", format!("{APP}.local"))
            .body(Empty::<Bytes>::new())
            .ok()?;
        let res = send.send_request(req).await.ok()?;
        let body = if res.status().is_success() {
            Limited::new(res.into_body(), MAX_BODY).collect().await.ok()
        } else {
            None
        };
        conn.abort();
        Some(body?.to_bytes())
    })
    .await
    .map_err(|_| Fail::Timeout)?
    .ok_or(Fail::Protocol)?;
    let value = serde_json::from_slice(&body).map_err(|_| Fail::Protocol)?;
    Ok((value, fingerprint))
}
