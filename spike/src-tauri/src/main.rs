#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    collections::HashMap,
    fs,
    net::{Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex},
};

use calendar_check::{
    images,
    net::{self, Identity, Outcome},
};
use serde::Serialize;
use tauri::{
    ipc::{InvokeBody, Request},
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};

struct Check {
    dir: PathBuf,
    port: u16,
    fingerprint: String,
    /// 서버를 열지 못했을 때의 이유
    server_error: Mutex<Option<String>>,
    /// 접속해 본 주소와 그때의 인증서 지문
    known: Mutex<HashMap<String, String>>,
}

#[derive(Serialize)]
struct Info {
    name: String,
    ips: Vec<String>,
    port: u16,
    fingerprint: String,
    server_error: Option<String>,
    version: &'static str,
    os: &'static str,
    exe: String,
    webview: String,
}

#[tauri::command]
fn info(check: State<Check>) -> Info {
    let ips = local_ip_address::list_afinet_netifas()
        .unwrap_or_default()
        .into_iter()
        .filter(|(_, ip)| ip.is_ipv4() && !ip.is_loopback())
        .map(|(_, ip)| ip.to_string())
        .collect();
    Info {
        name: net::Hello::local().name,
        ips,
        port: check.port,
        fingerprint: check.fingerprint.clone(),
        server_error: check.server_error.lock().unwrap().clone(),
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        exe: std::env::current_exe()
            .map(|p| p.display().to_string())
            .unwrap_or_default(),
        webview: tauri::webview_version().unwrap_or_default(),
    }
}

#[derive(Serialize)]
struct Both {
    /// 내 PC에서 상대에게
    out: Outcome,
    /// 상대가 내 PC로. 나가는 연결이 실패하면 확인할 수 없다
    back: Option<Outcome>,
}

#[tauri::command]
async fn connect(target: String, check: State<'_, Check>) -> Result<Both, ()> {
    let addr = match net::resolve(&target).await {
        Ok(addr) => addr,
        Err(e) => {
            return Ok(Both {
                out: Outcome::Fail(e),
                back: None,
            })
        }
    };
    let key = addr.to_string();
    let pinned = check.known.lock().unwrap().get(&key).cloned();
    let out = net::reach(addr, pinned.as_deref()).await;
    let back = match &out {
        Ok(r) => {
            let known = {
                let mut known = check.known.lock().unwrap();
                known.insert(key, r.fingerprint.clone());
                serde_json::to_vec(&*known).unwrap_or_default()
            };
            let _ = fs::write(check.dir.join("known.json"), known);
            Some(
                net::reach_back(addr, check.port, &r.fingerprint)
                    .await
                    .into(),
            )
        }
        Err(_) => None,
    };
    Ok(Both {
        out: out.into(),
        back,
    })
}

/// 상대가 앱을 다시 설치해 인증서가 바뀐 경우, 사용자가 확인한 뒤 새로 받아들인다.
#[tauri::command]
async fn forget(target: String, check: State<'_, Check>) -> Result<(), ()> {
    if let Ok(addr) = net::resolve(&target).await {
        check.known.lock().unwrap().remove(&addr.to_string());
    }
    Ok(())
}

#[tauri::command]
async fn save_image(request: Request<'_>, check: State<'_, Check>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("이미지 데이터가 아닙니다".into());
    };
    images::save(&check.dir.join("images"), bytes)
}

#[tauri::command]
fn list_images(check: State<Check>) -> Vec<String> {
    images::list(&check.dir.join("images"))
}

#[tauri::command]
fn toast(app: AppHandle) -> Result<(), String> {
    show_toast(&app, "캘린더 알림 시험", "버튼을 눌러 보세요")
}

#[cfg(windows)]
fn show_toast(app: &AppHandle, title: &str, text: &str) -> Result<(), String> {
    use tauri_winrt_notification::Toast;
    // 설치하지 않고 실행하면 Windows가 앱을 알아보지 못해 토스트가 뜨지 않으므로 대신할 ID를 쓴다
    let id = if tauri::is_dev() {
        Toast::POWERSHELL_APP_ID
    } else {
        &app.config().identifier
    };
    let handle = app.clone();
    Toast::new(id)
        .title(title)
        .text1(text)
        .add_button("10초 뒤 다시", "snooze")
        .add_button("열기", "open")
        .on_activated(move |action| {
            let action = action.unwrap_or_default();
            let _ = handle.emit("toast", &action);
            if action == "snooze" {
                let again = handle.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                    let shown = show_toast(&again, "다시 알림", "10초가 지나 다시 표시했습니다");
                    let _ = again.emit("toast", if shown.is_ok() { "again" } else { "failed" });
                });
            } else {
                show(&handle);
            }
            Ok(())
        })
        .show()
        .map_err(|e| format!("알림을 띄우지 못했습니다: {e}"))
}

#[cfg(not(windows))]
fn show_toast(_: &AppHandle, _: &str, _: &str) -> Result<(), String> {
    Err("Windows에서만 확인할 수 있습니다".into())
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        let _ = app.emit("shown", ());
    }
}

#[derive(Clone, Serialize)]
struct Incoming {
    ip: String,
    what: &'static str,
    /// 창이 닫혀 있을 때 받은 요청인지
    hidden: bool,
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let dir = match dev_env("CALENDAR_CHECK_DIR") {
        Some(d) => d.into(),
        None => app.path().app_data_dir()?,
    };
    fs::create_dir_all(&dir)?;
    let identity = Identity::load_or_create(&dir)?;
    let port = dev_env("CALENDAR_CHECK_PORT")
        .and_then(|p| p.parse().ok())
        .unwrap_or(net::DEFAULT_PORT);
    let known = fs::read(dir.join("known.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    app.manage(Check {
        dir,
        port,
        fingerprint: identity.fingerprint(),
        server_error: Mutex::default(),
        known: Mutex::new(known),
    });

    tauri::async_runtime::spawn(async move {
        let from = handle.clone();
        let on_request = Arc::new(move |ip: std::net::IpAddr, what| {
            let hidden = from
                .get_webview_window("main")
                .is_some_and(|w| !w.is_visible().unwrap_or(true));
            let _ = from.emit(
                "incoming",
                Incoming {
                    ip: ip.to_string(),
                    what,
                    hidden,
                },
            );
        });
        let addr: SocketAddr = (Ipv4Addr::UNSPECIFIED, port).into();
        let result = match net::serve(&identity, addr, on_request) {
            Ok((_, run)) => run.await,
            Err(e) => Err(e),
        };
        if let Err(e) = result {
            *handle.state::<Check>().server_error.lock().unwrap() = Some(e.to_string());
            let _ = handle.emit("server-error", e.to_string());
        }
    });

    let open = MenuItem::with_id(app, "open", "열기", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;
    let mut tray = TrayIconBuilder::new()
        .tooltip("캘린더 사전 점검")
        .menu(&Menu::with_items(app, &[&open, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// 한 PC에서 두 개를 띄워 시험할 때만 쓰는 값. 배포용 빌드에서는 무시한다.
fn dev_env(key: &str) -> Option<String> {
    cfg!(debug_assertions)
        .then(|| std::env::var(key).ok())
        .flatten()
}

fn main() {
    let mut builder = tauri::Builder::default();
    if dev_env("CALENDAR_CHECK_DIR").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)));
    }
    builder
        .register_uri_scheme_protocol("img", |ctx, req| {
            let dir = ctx.app_handle().state::<Check>().dir.join("images");
            let hash = req.uri().path().trim_start_matches('/');
            let (status, mime, body) = match images::load(&dir, hash) {
                Some((bytes, mime)) => (200, mime, bytes),
                None => (404, "text/plain", Vec::new()),
            };
            tauri::http::Response::builder()
                .status(status)
                .header("content-type", mime)
                .header("x-content-type-options", "nosniff")
                .body(body)
                .expect("올바른 응답")
        })
        .invoke_handler(tauri::generate_handler![
            info,
            connect,
            forget,
            save_image,
            list_images,
            toast
        ])
        .on_window_event(|w, e| {
            // 창을 닫아도 트레이에 남아 요청을 계속 받는다
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .setup(setup)
        .run(tauri::generate_context!())
        .expect("앱을 시작하지 못했습니다");
}
