//! 브라우저에서 화면을 시험하기 위한 서버. 앱과 같은 핵심 로직을 HTTP로 연다.
//! 이 PC에서만 접속할 수 있고 배포에는 들어가지 않는다.
//!
//! cargo run --example dev_server -- <데이터 폴더> [포트]

use team_calendar::{api, images, Store};
use tiny_http::{Header, Method, Response, Server};

fn main() {
    let mut args = std::env::args().skip(1);
    let dir = args.next().expect("데이터 폴더를 지정하세요");
    let port = args.next().unwrap_or_else(|| "1421".into());
    let mut store = Store::open(dir.as_ref()).expect("데이터를 열지 못했습니다");
    store.housekeeping().expect("정리와 백업");
    let server = Server::http(format!("127.0.0.1:{port}")).expect("포트를 열지 못했습니다");
    for mut req in server.incoming_requests() {
        let header = |k: &str, v: &str| Header::from_bytes(k, v).unwrap();
        let mut body = Vec::new();
        let _ = req.as_reader().read_to_end(&mut body);
        if let Some(hash) = req.url().strip_prefix("/img/") {
            let _ = match images::load(&store.image_dir(), hash) {
                Some((bytes, mime)) => req.respond(Response::from_data(bytes).with_header(header("content-type", mime))),
                None => req.respond(Response::empty(404)),
            };
            continue;
        }
        let (status, text) = if *req.method() == Method::Post {
            let out = if req.url() == "/image" {
                store.save_image(&body).map(Into::into).map_err(|e| e.to_string())
            } else {
                serde_json::from_slice(&body)
                    .map_err(|e| e.to_string())
                    .and_then(|c| api::run(&mut store, c).map_err(|e| e.to_string()))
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
