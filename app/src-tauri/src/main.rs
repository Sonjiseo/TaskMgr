#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use serde_json::Value;
use tauri::{
    http,
    ipc::{InvokeBody, Request},
    webview::PageLoadEvent,
    AppHandle, Manager, State,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use team_calendar::{
    api::{self, Command},
    images,
    Store,
};

/// 데이터를 열지 못해도 이유를 화면에 보여줄 수 있도록 오류를 함께 담아 둔다.
type Shared = Arc<Mutex<Result<Store, String>>>;

fn with<T>(shared: &Shared, f: impl FnOnce(&mut Store) -> team_calendar::Result<T>) -> Result<T, String> {
    let mut guard = shared.lock().unwrap_or_else(PoisonError::into_inner);
    f(guard.as_mut().map_err(|e| e.clone())?).map_err(|e| e.to_string())
}

#[tauri::command]
async fn call(command: Command, store: State<'_, Shared>) -> Result<Value, String> {
    with(&store, |s| api::run(s, command))
}

/// 폴더를 고르면 백업 위치를 바꾼다. 취소하면 `false`.
#[tauri::command]
async fn pick_backup_dir(app: AppHandle, store: State<'_, Shared>) -> Result<bool, String> {
    let picked = app.dialog().file().set_title("백업 폴더 고르기").blocking_pick_folder();
    let Some(dir) = picked.and_then(|p| p.into_path().ok()) else { return Ok(false) };
    // 네트워크 폴더를 여럿이 함께 써도 서로의 백업과 섞이지 않게 PC와 사용자마다 폴더를 나눈다
    let var = |k| std::env::var(k).unwrap_or_default();
    let mine = format!("Team Calendar ({} {})", var("COMPUTERNAME"), var("USERNAME"));
    let dir = if dir.ends_with(&mine) { dir } else { dir.join(mine) };
    with(&store, |s| s.set_backup_dir(&dir)).map(|()| true)
}

#[tauri::command]
async fn open_backup_dir(app: AppHandle, store: State<'_, Shared>) -> Result<(), String> {
    let dir = with(&store, |s| s.backups())?.dir;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_image(request: Request<'_>, store: State<'_, Shared>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("이미지 데이터가 아닙니다".into()) };
    with(&store, |s| s.save_image(bytes))
}

/// 본문의 링크를 기본 브라우저나 메일 앱으로 연다. 프로그램이나 파일을 실행하는 주소는 열지 않는다.
#[tauri::command]
async fn open_link(app: AppHandle, url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !["http://", "https://", "mailto:"].iter().any(|p| lower.starts_with(p)) {
        return Err("열 수 없는 링크입니다".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// 화면보다 큰 창은 아래쪽 단추가 가려지므로 화면에 맞춘다. 배율이 높은 노트북에서 처음 열 때 생긴다.
fn fit_screen(w: &tauri::WebviewWindow) -> tauri::Result<()> {
    let Some(screen) = w.current_monitor()?.or(w.primary_monitor()?) else { return Ok(()) };
    let (area, size) = (screen.work_area().size, w.outer_size()?);
    if w.is_maximized()? || (size.width <= area.width && size.height <= area.height) {
        return Ok(());
    }
    // 최대화를 풀었을 때 돌아갈 크기
    w.set_size(tauri::PhysicalSize::new(size.width.min(area.width * 9 / 10), size.height.min(area.height * 9 / 10)))?;
    w.center()?;
    w.maximize()
}

fn main() {
    tauri::Builder::default()
        // 두 번 실행하면 이미 떠 있는 창을 보여준다
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol("img", |ctx, req, out| {
            let dir = ctx.app_handle().path().app_data_dir().map(|d| d.join(images::DIR));
            let hash = req.uri().path().trim_start_matches('/').to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                let found = dir.ok().and_then(|d| images::load(&d, &hash));
                let (status, mime, body) = match found {
                    Some((bytes, mime)) => (200, mime, bytes),
                    None => (404, "text/plain", Vec::new()),
                };
                let res = http::Response::builder()
                    .status(status)
                    .header("content-type", mime)
                    .header("x-content-type-options", "nosniff");
                out.respond(res.body(body).expect("올바른 응답"));
            });
        })
        .invoke_handler(tauri::generate_handler![call, pick_backup_dir, open_backup_dir, save_image, open_link])
        // 창을 만든 직후에는 크기를 알 수 없는 환경이 있어, 화면을 읽은 뒤에 한 번 더 맞춘다
        .on_page_load(|view, load| {
            if load.event() == PageLoadEvent::Finished {
                if let Some(w) = view.get_webview_window("main") {
                    let _ = fit_screen(&w);
                }
            }
        })
        .setup(|app| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = fit_screen(&w);
            }
            let dir = app.path().app_data_dir()?;
            let store: Shared = Arc::new(Mutex::new(
                Store::open(&dir).map_err(|e| format!("{e}\n데이터 위치: {}", dir.display())),
            ));
            app.manage(store.clone());
            std::thread::spawn(move || loop {
                if let Err(e) = with(&store, Store::housekeeping) {
                    eprintln!("정리와 백업 실패: {e}");
                }
                std::thread::sleep(Duration::from_secs(30 * 60));
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("앱을 시작하지 못했습니다");
}
