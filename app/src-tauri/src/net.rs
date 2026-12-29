//! PC끼리 직접 통신하는 데 필요한 TLS. 모든 PC가 자체 서명 인증서를 하나씩 갖고, 상대는 인증서 지문으로 구별한다.

use std::{
    fs, io,
    net::SocketAddr,
    path::Path,
    sync::Arc,
    time::Duration,
};

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{ring, verify_tls12_signature, verify_tls13_signature, CryptoProvider},
    pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime},
    ClientConfig, DigitallySignedStruct, ServerConfig, SignatureScheme,
};
use sha2::{Digest, Sha256};
use tokio::{net::TcpStream, time::timeout};

pub const DEFAULT_PORT: u16 = 47810;
/// 접속 주소와 관계없이 쓰는 이름. 상대 확인은 지문으로 한다.
const HOST: &str = "team-calendar.local";
const STEP: Duration = Duration::from_secs(4);
const TRANSFER: Duration = Duration::from_secs(60);

/// ring은 양자 내성 암호가 없어 권장되지 않는다고 표시되지만, 대안인 aws-lc-rs는
/// Windows에서 추가 빌드 도구가 필요하다.
#[allow(deprecated)]
fn provider() -> Arc<CryptoProvider> {
    Arc::new(ring::default_provider())
}

pub fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// 이 PC의 인증서와 개인 키. 처음 쓸 때 만들고 이후에는 그대로 쓴다.
pub struct Identity {
    cert: Vec<u8>,
    key: Vec<u8>,
}

impl Identity {
    pub fn load_or_create(dir: &Path) -> io::Result<Self> {
        let path = dir.join("identity");
        if let Ok(both) = fs::read(&path) {
            if let Some((len, rest)) = both.split_first_chunk::<4>() {
                let len = u32::from_be_bytes(*len) as usize;
                if len < rest.len() {
                    return Ok(Self { cert: rest[..len].into(), key: rest[len..].into() });
                }
            }
        }
        fs::create_dir_all(dir)?;
        let made = rcgen::generate_simple_self_signed(vec![HOST.into()]).map_err(io::Error::other)?;
        let id = Self { cert: made.cert.der().to_vec(), key: made.signing_key.serialize_der() };
        // 한 파일로 써서 인증서와 키가 어긋나지 않게 한다
        let mut both = (id.cert.len() as u32).to_be_bytes().to_vec();
        both.extend(&id.cert);
        both.extend(&id.key);
        let tmp = dir.join("identity.tmp");
        fs::write(&tmp, both)?;
        #[cfg(unix)]
        fs::set_permissions(&tmp, std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
        fs::rename(tmp, path)?;
        Ok(id)
    }

    pub fn fingerprint(&self) -> String {
        sha(&self.cert)
    }

    pub fn server_config(&self) -> io::Result<Arc<ServerConfig>> {
        let key = PrivateKeyDer::from(PrivatePkcs8KeyDer::from(self.key.clone()));
        let mut config = ServerConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .map_err(io::Error::other)?
            .with_no_client_auth()
            .with_single_cert(vec![CertificateDer::from(self.cert.clone())], key)
            .map_err(io::Error::other)?;
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(Arc::new(config))
    }
}

/// 실패 원인. 사용자가 무엇을 확인해야 하는지에 따라 나눈다.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fail {
    /// 주소를 찾을 수 없음
    Name,
    /// 응답이 없음. 방화벽이 막거나 PC가 꺼져 있을 때 나타난다
    Timeout,
    /// PC는 응답했지만 포트가 닫혀 있음
    Refused,
    Unreachable,
    /// 연결은 됐지만 이 앱의 응답이 아님
    Protocol,
    /// 전에 본 인증서와 다름
    Changed,
    /// 요청이 너무 많음
    Busy,
}

impl Fail {
    pub fn text(self) -> &'static str {
        match self {
            Fail::Name => "주소를 찾을 수 없습니다. IP나 PC 이름을 확인하세요",
            Fail::Timeout => "응답이 없습니다. 상대 PC가 꺼져 있거나 방화벽이 막고 있습니다",
            Fail::Refused => "상대 PC에 앱이 꺼져 있거나 공유가 꺼져 있습니다",
            Fail::Unreachable => "상대 PC까지 가는 네트워크 경로가 없습니다",
            Fail::Protocol => "이 앱의 응답이 아닙니다. 주소와 포트를 확인하세요",
            Fail::Changed => "전에 연결한 PC가 아닙니다. 상대가 앱을 새로 설치했다면 삭제하고 다시 추가하세요",
            Fail::Busy => "상대에게 온 요청이 많습니다. 잠시 뒤 다시 시도하세요",
        }
    }
}

/// 자체 서명 인증서를 받아들이되, 상대가 그 인증서의 개인 키를 실제로 가졌는지는 검증한다.
/// 누구의 인증서인지는 연결한 뒤 지문으로 판단한다.
#[derive(Debug)]
struct AnyCert(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyCert {
    fn verify_server_cert(&self, _: &CertificateDer, _: &[CertificateDer], _: &ServerName, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, message: &[u8], cert: &CertificateDer, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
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
    let target = if input.contains(':') { input.to_owned() } else { format!("{input}:{DEFAULT_PORT}") };
    let found = timeout(STEP, tokio::net::lookup_host(target)).await.map_err(|_| Fail::Name)?.map_err(|_| Fail::Name)?;
    // 서버가 IPv4로만 받으므로 IPv4 주소를 고른다
    found.into_iter().find(SocketAddr::is_ipv4).ok_or(Fail::Name)
}

pub struct Response {
    pub status: u16,
    pub body: Bytes,
    pub fingerprint: String,
}

pub struct Ask<'a> {
    pub path: &'a str,
    /// 있으면 POST로 보낸다
    pub json: Option<Vec<u8>>,
    pub token: Option<&'a str>,
    /// 상대의 인증서 지문. 다르면 아무것도 보내지 않는다
    pub pinned: Option<&'a str>,
    pub max: usize,
}

pub async fn send(addr: SocketAddr, ask: Ask<'_>) -> Result<Response, Fail> {
    let tcp = timeout(STEP, TcpStream::connect(addr)).await.map_err(|_| Fail::Timeout)?.map_err(|e| match e.kind() {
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
    let name = ServerName::try_from(HOST).map_err(|_| Fail::Protocol)?;
    let tls = timeout(STEP, tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, tcp))
        .await
        .map_err(|_| Fail::Timeout)?
        .map_err(|_| Fail::Protocol)?;

    // 토큰을 보내기 전에 상대가 맞는지 먼저 확인한다
    let cert = tls.get_ref().1.peer_certificates().and_then(|c| c.first()).ok_or(Fail::Protocol)?;
    let fingerprint = sha(cert);
    if ask.pinned.is_some_and(|p| p != fingerprint) {
        return Err(Fail::Changed);
    }
    let mut req = hyper::Request::builder().uri(ask.path).header("host", HOST);
    if let Some(token) = ask.token {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    if ask.json.is_some() {
        req = req.method("POST").header("content-type", "application/json");
    }
    let req = req.body(Full::new(Bytes::from(ask.json.unwrap_or_default()))).map_err(|_| Fail::Protocol)?;
    let (status, body) = timeout(TRANSFER, async {
        let io = hyper_util::rt::TokioIo::new(tls);
        let (mut send, conn) = hyper::client::conn::http1::handshake(io).await.ok()?;
        let conn = tokio::spawn(conn);
        let out = async {
            let res = send.send_request(req).await.ok()?;
            let status = res.status().as_u16();
            Some((status, Limited::new(res.into_body(), ask.max).collect().await.ok()?.to_bytes()))
        }
        .await;
        conn.abort();
        out
    })
    .await
    .map_err(|_| Fail::Timeout)?
    .ok_or(Fail::Protocol)?;
    Ok(Response { status, body, fingerprint })
}
