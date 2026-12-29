//! 브라우저에서 화면을 시험하기 위한 서버. 앱과 같은 핵심 로직을 HTTP로 연다.
//! 이 PC에서만 접속할 수 있고 배포에는 들어가지 않는다.
//!
//! cargo run --example dev_server -- <데이터 폴더> [포트]

use std::sync::{Arc, Mutex};

use team_calendar::{
    api, holidays, images,
    share::{self, Share},
    Store,
};
use tiny_http::{Header, Method, Response, Server};

fn main() {
    let mut args = std::env::args().skip(1);
    let dir = args.next().expect("데이터 폴더를 지정하세요");
    let port = args.next().unwrap_or_else(|| "1421".into());
    let mut store = Store::open(dir.as_ref()).expect("데이터를 열지 못했습니다");
    store.housekeeping().expect("정리와 백업");
    let store = Arc::new(Mutex::new(Ok(store)));
    let share = Share::start(dir.as_ref(), store.clone(), |_| {}).expect("공유를 시작하지 못했습니다");
    let server = Server::http(format!("127.0.0.1:{port}")).expect("포트를 열지 못했습니다");
    for mut req in server.incoming_requests() {
        let header = |k: &str, v: &str| Header::from_bytes(k, v).unwrap();
        let mut body = Vec::new();
        let _ = req.as_reader().read_to_end(&mut body);
        if let Some(hash) = req.url().strip_prefix("/img/") {
            let base: &std::path::Path = dir.as_ref();
            let _ = match images::load(&base.join(images::DIR), hash).or_else(|| images::load(&share::image_dir(base), hash)) {
                Some((bytes, mime)) => req.respond(Response::from_data(bytes).with_header(header("content-type", mime))),
                None => req.respond(Response::empty(404)),
            };
            continue;
        }
        let (status, text) = if *req.method() == Method::Post {
            let out = if req.url() == "/share" {
                serde_json::from_slice(&body).map_err(|e| e.to_string()).and_then(|c| share.run(c))
            } else if req.url() == "/holidays" {
                let now = chrono::Utc::now().timestamp();
                let lock = || store.lock().unwrap();
                let from = lock().as_ref().unwrap().holiday_sources(now, true).unwrap();
                let got = tokio::runtime::Runtime::new().unwrap().block_on(holidays::fetch(&from));
                let done = got.is_some();
                lock().as_mut().unwrap().keep_holidays(now, got).unwrap();
                Ok(done.into())
            } else if req.url() == "/image" {
                let store = store.lock().unwrap();
                let store = store.as_ref().unwrap();
                store.save_image(&body).map(Into::into).map_err(|e| e.to_string())
            } else {
                serde_json::from_slice(&body)
                    .map_err(|e| e.to_string())
                    .and_then(|c| api::run(store.lock().unwrap().as_mut().unwrap(), c).map_err(|e| e.to_string()))
            };
            match out {
                Ok(v) => (200, v.to_string()),
                Err(e) => (400, serde_json::Value::from(e).to_string()),
            }
        } else {
            (204, String::new())
        };
        let _ = req.respond(
            Response::from_string(text)
                .with_status_code(status)
                .with_header(header("access-control-allow-origin", "http://localhost:1420"))
                .with_header(header("access-control-allow-headers", "content-type")),
        );
    }
}
