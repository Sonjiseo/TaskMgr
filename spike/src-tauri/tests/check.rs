use std::{
    net::{Ipv4Addr, SocketAddr, TcpListener},
    path::PathBuf,
    sync::{Arc, Mutex},
};

use calendar_check::{
    images,
    net::{self, Fail, Identity},
};

fn dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("calendar-check-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

fn any() -> SocketAddr {
    (Ipv4Addr::LOCALHOST, 0).into()
}

type Seen = Arc<Mutex<Vec<&'static str>>>;

fn start(name: &str) -> (Identity, SocketAddr, Seen) {
    let id = Identity::load_or_create(&dir(name)).unwrap();
    let seen = Seen::default();
    let log = seen.clone();
    let (addr, run) = net::serve(
        &id,
        any(),
        Arc::new(move |_, what| log.lock().unwrap().push(what)),
    )
    .unwrap();
    tokio::spawn(run);
    (id, addr, seen)
}

#[tokio::test]
async fn two_pcs_reach_each_other() {
    let (a, a_addr, a_seen) = start("a");
    let (b, b_addr, b_seen) = start("b");
    let to_b = net::reach(b_addr, None).await.unwrap();
    assert_eq!(to_b.fingerprint, b.fingerprint());
    let back = net::reach_back(b_addr, a_addr.port(), &to_b.fingerprint)
        .await
        .unwrap();
    assert_eq!(back.fingerprint, a.fingerprint());
    assert_eq!(*b_seen.lock().unwrap(), ["hello", "reverse"]);
    assert_eq!(*a_seen.lock().unwrap(), ["hello"]);
}

#[tokio::test]
async fn one_way_block_is_reported() {
    let (_, b_addr, _) = start("oneway");
    let closed = TcpListener::bind(any())
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let b = net::reach(b_addr, None).await.unwrap();
    let back = net::reach_back(b_addr, closed, &b.fingerprint).await;
    assert_eq!(back.unwrap_err(), Fail::Refused);
}

#[tokio::test]
async fn different_certificate_is_rejected_before_any_request() {
    let (_, addr, seen) = start("changed");
    assert_eq!(
        net::reach(addr, Some(&"0".repeat(64))).await.unwrap_err(),
        Fail::Changed
    );
    assert!(seen.lock().unwrap().is_empty());
}

#[tokio::test]
async fn failures_are_told_apart() {
    let closed = TcpListener::bind(any()).unwrap().local_addr().unwrap();
    assert_eq!(net::reach(closed, None).await.unwrap_err(), Fail::Refused);
    // 연결은 받지만 응답하지 않는 프로그램
    let silent = TcpListener::bind(any()).unwrap();
    assert_eq!(
        net::reach(silent.local_addr().unwrap(), None)
            .await
            .unwrap_err(),
        Fail::Timeout
    );
    for bad in ["", "http://10.0.0.1/", "a b", "nope.invalid"] {
        assert_eq!(net::resolve(bad).await.unwrap_err(), Fail::Name, "{bad}");
    }
    assert_eq!(
        net::resolve(" 10.20.3.41 ").await.unwrap().to_string(),
        "10.20.3.41:47810"
    );
    assert_eq!(net::resolve("10.20.3.41:5000").await.unwrap().port(), 5000);
}

#[test]
fn port_in_use_is_an_error() {
    let taken = TcpListener::bind(any()).unwrap();
    let id = Identity::load_or_create(&dir("taken")).unwrap();
    assert!(net::serve(&id, taken.local_addr().unwrap(), Arc::new(|_, _| {})).is_err());
}

#[test]
fn identity_survives_restart() {
    let d = dir("identity");
    let first = Identity::load_or_create(&d).unwrap().fingerprint();
    assert_eq!(first, Identity::load_or_create(&d).unwrap().fingerprint());
}

#[test]
fn images_are_checked_and_deduplicated() {
    let d = dir("images");
    let png = b"\x89PNG\r\n\x1a\nrest".to_vec();
    let hash = images::save(&d, &png).unwrap();
    assert_eq!(images::save(&d, &png).unwrap(), hash);
    assert_eq!(images::list(&d), [hash.as_str()]);
    assert_eq!(images::load(&d, &hash).unwrap(), (png, "image/png"));
    assert!(images::save(&d, b"<svg onload=alert(1)>").is_err());
    assert!(images::save(&d, &vec![0; images::MAX_BYTES + 1]).is_err());
    assert!(images::load(&d, "../identity/key.der").is_none());
}
