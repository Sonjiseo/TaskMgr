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
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    window::{Color, Effect, EffectsBuilder},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;
use team_calendar::{
    api::{self, Command},
    holidays, images,
    remind::{Alert, Reminder},
    share::{self, Share, SharedStore as Shared},
    Scale, Settings, Store, Theme,
};

fn with<T>(shared: &Shared, f: impl FnOnce(&mut Store) -> team_calendar::Result<T>) -> Result<T, String> {
    let mut guard = shared.lock().unwrap_or_else(PoisonError::into_inner);
    f(guard.as_mut().map_err(|e| e.clone())?).map_err(|e| e.to_string())
}

#[tauri::command]
async fn call(command: Command, window: WebviewWindow, store: State<'_, Shared>) -> Result<Value, String> {
    let adds = matches!(command, Command::CreateEvent { .. } | Command::AddTask { .. });
    let out = with(&store, |s| api::run(s, command))?;
    // 입력창에서 넣은 것을 뒤에 열려 있는 달력에도 보인다
    if adds && window.label() == QUICK {
        let _ = window.emit("changed", ());
    }
    Ok(out)
}

/// 공유를 시작하지 못해도 내 일정은 쓸 수 있어야 한다
type Sharing = Arc<Result<Share, String>>;

#[tauri::command]
async fn share_call(command: share::Command, sharing: State<'_, Sharing>) -> Result<Value, String> {
    let sharing = sharing.inner().clone();
    let run = move || sharing.as_ref().as_ref().map_err(|e| format!("공유 기능을 시작하지 못했습니다: {e}"))?.run(command);
    tauri::async_runtime::spawn_blocking(run).await.map_err(|e| e.to_string())?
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

/// 공휴일을 받아 온다. 받지 못하면 `false`를 돌려주고 가진 것을 계속 쓴다.
#[tauri::command]
async fn update_holidays(store: State<'_, Shared>) -> Result<bool, String> {
    refresh_holidays(store.inner(), true).await.map(|done| done == Some(true))
}

/// 받을 때가 아니었으면 `None`
async fn refresh_holidays(store: &Shared, force: bool) -> Result<Option<bool>, String> {
    let now = || chrono::Utc::now().timestamp();
    let from = with(store, |s| s.holiday_sources(now(), force))?;
    if from.is_empty() {
        return Ok(None);
    }
    let got = holidays::fetch(&from).await;
    let done = got.is_some();
    with(store, |s| s.keep_holidays(now(), got))?;
    Ok(Some(done))
}

/// 화면이 처리할 일. 창이 아직 없을 수 있으므로 담아 두고 화면이 가져가게 한다.
#[derive(Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Ask {
    /// 입력창에서 쓰던 일정을 이어서 자세히 쓰기
    Compose { event: Value },
    /// 알림에서 고른 일정 열기
    #[cfg_attr(not(windows), allow(dead_code))]
    Open { alert: Alert },
    /// 토스트를 띄울 수 없는 환경에서 화면 안에 알리기
    Alert { alert: Alert },
    /// 시작할 때 되지 않은 일
    Notice { text: String },
}

#[derive(Default)]
struct Asks(Mutex<Vec<Ask>>);

#[tauri::command]
fn take_asks(asks: State<Asks>) -> Vec<Ask> {
    std::mem::take(&mut asks.0.lock().unwrap_or_else(PoisonError::into_inner))
}

fn ask(app: &AppHandle, what: Ask) {
    app.state::<Asks>().0.lock().unwrap_or_else(PoisonError::into_inner).push(what);
    let _ = app.emit("ask", ());
}

/// 창을 보여준다. 숨긴 채로 시작했으면 이때 처음 만든다.
fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        return reveal(&w);
    }
    // Windows에서는 메뉴나 단축키를 처리하는 중에 창을 만들면 멈출 수 있어 따로 만든다
    let app = app.clone();
    std::thread::spawn(move || {
        let config = app.config().app.windows.first()?;
        reveal(&WebviewWindowBuilder::from_config(&app, config).ok()?.build().ok()?);
        Some(())
    });
}
fn reveal(w: &WebviewWindow) {
    zoom(w, settings(w.app_handle()).scale);
    let _ = w.show();
    let _ = w.unminimize();
    let _ = w.set_focus();
    let _ = fit_screen(w);
}

/// 달력을 열지 않고 한 줄로 추가하는 작은 창
const QUICK: &str = "quick";
const QUICK_WIDTH: f64 = 600.0;

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Event,
    Task,
}
/// 입력창이 무엇을 추가하려고 열렸는지. 창이 아직 없을 수 있으므로 담아 두고 화면이 가져가게 한다.
#[derive(Default)]
struct Quick(Mutex<Option<Kind>>);

/// 입력창을 부탁한다. 화면이 내용을 다 그린 뒤 `quick_show`로 띄워서 빈 창이 보이지 않게 한다.
fn quick(app: &AppHandle, kind: Kind) {
    *app.state::<Quick>().0.lock().unwrap_or_else(PoisonError::into_inner) = Some(kind);
    if app.get_webview_window(QUICK).is_some() {
        let _ = app.emit("quick", ());
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let made = WebviewWindowBuilder::new(&app, QUICK, WebviewUrl::App("index.html?quick".into()))
            .title("빠른 입력")
            .inner_size(QUICK_WIDTH, 160.0)
            .visible(false)
            .decorations(false)
            .transparent(true)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .build();
        match made {
            Ok(w) => round(&w),
            Err(e) => eprintln!("입력창을 만들지 못했습니다: {e}"),
        }
    });
}

/// Windows 11에서 모서리를 둥글게 한다. 그 전 버전은 이 값을 모르므로 각진 채로 둔다.
fn round(_w: &WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = _w.hwnd() {
        use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
        let how = DWMWCP_ROUND;
        // SAFETY: 방금 만든 창이고, `how`는 호출하는 동안 살아 있다
        unsafe { DwmSetWindowAttribute(hwnd.0 as _, DWMWA_WINDOW_CORNER_PREFERENCE as u32, (&raw const how).cast(), size_of_val(&how) as u32) };
    }
}

#[tauri::command]
fn take_quick(quick: State<Quick>) -> Option<Kind> {
    quick.0.lock().unwrap_or_else(PoisonError::into_inner).take()
}

/// 입력창을 내용의 높이에 맞춘다. `open`이면 마우스가 있는 모니터에 띄운다.
#[tauri::command]
async fn quick_show(window: WebviewWindow, height: f64, open: bool, dark: bool) -> Result<(), String> {
    let (app, set) = (window.app_handle(), settings(window.app_handle()));
    let ratio = zoom(&window, set.scale);
    let size = LogicalSize::new(QUICK_WIDTH * ratio, height.clamp(60.0, 600.0) * ratio);
    let run = || -> tauri::Result<()> {
        if !open {
            return window.set_size(size);
        }
        // 뒤가 흐리게 비친다. 색은 Windows 10에서만 쓰인다
        let tint = if dark { Color(28, 28, 28, 190) } else { Color(255, 255, 255, 190) };
        let _ = window.set_theme(match set.theme {
            Theme::Auto => None,
            Theme::Light => Some(tauri::Theme::Light),
            Theme::Dark => Some(tauri::Theme::Dark),
        });
        let _ = window.set_effects(EffectsBuilder::new().effect(Effect::Acrylic).color(tint).build());
        let here = app.cursor_position().and_then(|p| app.monitor_from_point(p.x, p.y)).ok().flatten();
        if let Some(screen) = here.or(app.primary_monitor()?) {
            let (area, k) = (screen.work_area(), screen.scale_factor());
            let px = size.to_physical::<i32>(k);
            let at = PhysicalPosition::new(area.position.x + (area.size.width as i32 - px.width) / 2, area.position.y + area.size.height as i32 / 5);
            // 배율이 다른 모니터로 옮기면 크기가 바뀌므로 옮긴 뒤에 크기를 정하고 자리를 다시 맞춘다
            window.set_position(at)?;
            window.set_size(px)?;
            window.set_position(at)?;
        }
        window.show()?;
        window.set_focus()
    };
    run().map_err(|e| e.to_string())
}

#[tauri::command]
fn quick_hide(window: WebviewWindow) {
    let _ = window.hide();
}

/// 쓰던 내용을 달력의 편집 창으로 넘긴다
#[tauri::command]
async fn quick_more(window: WebviewWindow, event: Value) {
    let _ = window.hide();
    show(window.app_handle());
    ask(window.app_handle(), Ask::Compose { event });
}

/// 화면 전체의 크기. 글자와 여백이 같은 비율로 줄어 서로의 자리는 그대로다.
fn zoom(w: &WebviewWindow, scale: Scale) -> f64 {
    let ratio = if scale == Scale::Small { 0.88 } else { 1.0 };
    let _ = w.set_zoom(ratio);
    ratio
}
#[tauri::command]
fn set_scale(app: AppHandle, scale: Scale) {
    if let Some(w) = app.get_webview_window("main") {
        zoom(&w, scale);
    }
}

fn settings(app: &AppHandle) -> Settings {
    with(&app.state::<Shared>(), |s| s.settings()).unwrap_or_default()
}

fn set_hotkey(app: &AppHandle, key: &str) -> Option<String> {
    let keys = app.global_shortcut();
    let _ = keys.unregister_all();
    (!key.is_empty() && keys.register(key).is_err())
        .then(|| format!("{key} 단축키는 다른 프로그램이 쓰고 있습니다. 설정의 알림에서 다른 것을 고르세요"))
}

/// 단축키와 자동 시작을 설정에 맞춘다. 되지 않은 것은 이유를 돌려준다.
#[tauri::command]
async fn apply_system(app: AppHandle) -> Vec<String> {
    let set = settings(&app);
    let mut bad = Vec::from_iter(set_hotkey(&app, &set.hotkey));
    // 개발용 빌드는 시작 프로그램에 넣지 않는다
    if cfg!(all(windows, not(debug_assertions))) {
        let auto = app.autolaunch();
        if auto.is_enabled().unwrap_or(false) != set.autostart {
            let done = if set.autostart { auto.enable() } else { auto.disable() };
            if done.is_err() {
                bad.push("자동 시작을 바꾸지 못했습니다. 회사 정책으로 막혀 있을 수 있습니다".into());
            }
        }
    }
    bad
}

#[tauri::command]
async fn test_alert(app: AppHandle) {
    let now = chrono::Local::now().naive_local();
    let alert = Alert { id: String::new(), date: now.date(), title: "알림 시험".into(), text: "일정 알림은 이렇게 나옵니다".into(), end: now };
    notify(&app, &alert);
}

fn notify(app: &AppHandle, alert: &Alert) {
    if let Err(e) = toast(app, alert) {
        eprintln!("토스트를 띄우지 못했습니다: {e}");
        ask(app, Ask::Alert { alert: alert.clone() });
    }
}

const SNOOZE: i64 = 5;

#[tauri::command]
async fn snooze(app: AppHandle, alert: Alert) {
    let at = chrono::Local::now().naive_local() + chrono::Duration::minutes(SNOOZE);
    app.state::<Mutex<Reminder>>().lock().unwrap_or_else(PoisonError::into_inner).snooze(alert, at);
}

#[cfg(windows)]
fn toast(app: &AppHandle, alert: &Alert) -> Result<(), String> {
    use tauri_winrt_notification::{Duration, Toast};
    // 설치하지 않고 실행하면 Windows가 앱을 알아보지 못해 토스트가 뜨지 않으므로 대신할 ID를 쓴다
    let id = if tauri::is_dev() { Toast::POWERSHELL_APP_ID } else { &app.config().identifier };
    let (app, alert) = (app.clone(), alert.clone());
    Toast::new(id)
        .title(&alert.title)
        .text1(&alert.text)
        .duration(Duration::Long)
        .add_button("5분 뒤 다시", "snooze")
        .add_button("열기", "open")
        .on_activated(move |action| {
            if action.as_deref() == Some("snooze") {
                tauri::async_runtime::spawn(snooze(app.clone(), alert.clone()));
            } else {
                show(&app);
                ask(&app, Ask::Open { alert: alert.clone() });
            }
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn toast(_: &AppHandle, _: &Alert) -> Result<(), String> {
    Err("Windows에서만 됩니다".into())
}

/// 한꺼번에 많이 나오면(절전에서 깨어난 뒤 등) 하나로 모은다.
fn gather(list: Vec<Alert>) -> Vec<Alert> {
    if list.len() <= 3 {
        return list;
    }
    let names: Vec<_> = list.iter().take(4).map(|a| a.title.as_str()).collect();
    let more = if list.len() > 4 { format!(" 외 {}개", list.len() - 4) } else { String::new() };
    vec![Alert { title: format!("알림 {}개", list.len()), text: names.join(", ") + &more, ..list[0].clone() }]
}

fn watch_reminders(app: AppHandle) {
    std::thread::spawn(move || loop {
        let now = chrono::Local::now().naive_local();
        let found = {
            let reminder = app.state::<Mutex<Reminder>>();
            let mut reminder = reminder.lock().unwrap_or_else(PoisonError::into_inner);
            with(&app.state::<Shared>(), |s| reminder.due(s, now))
        };
        for a in gather(found.unwrap_or_default()) {
            notify(&app, &a);
        }
        std::thread::sleep(Duration::from_secs(5));
    });
}

fn tray(app: &tauri::App) -> tauri::Result<()> {
    let item = |id: &str, name: &str| MenuItem::with_id(app, id, name, true, None::<&str>);
    let line = PredefinedMenuItem::separator(app)?;
    let mut tray = TrayIconBuilder::new()
        .tooltip("캘린더")
        .menu(&Menu::with_items(app, &[&item("event", "일정 추가")?, &item("task", "할 일 추가")?, &line, &item("open", "캘린더 열기")?, &item("quit", "종료")?])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app),
            "event" => quick(app, Kind::Event),
            "task" => quick(app, Kind::Task),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// 화면보다 큰 창은 아래쪽 단추가 가려지므로 화면에 맞춘다. 배율이 높은 노트북에서 처음 열 때 생긴다.
fn fit_screen(w: &WebviewWindow) -> tauri::Result<()> {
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

/// 자동 시작할 때 붙는 인자
const HIDDEN: &str = "--hidden";

fn main() {
    tauri::Builder::default()
        // 두 번 실행하면 이미 떠 있는 창을 보여준다
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show(app);
        }))
        // 숨긴 상태는 기억하지 않는다. 제목 표시줄은 앱이 그리므로 예전 버전이 저장한 값도 쓰지 않는다
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(StateFlags::all() & !StateFlags::VISIBLE & !StateFlags::DECORATIONS).with_denylist(&[QUICK]).build())
        .plugin(tauri_plugin_autostart::Builder::new().arg(HIDDEN).build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, e| {
                    if e.state() == ShortcutState::Pressed {
                        quick(app, Kind::Event);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol("img", |ctx, req, out| {
            let dir = ctx.app_handle().path().app_data_dir();
            let hash = req.uri().path().trim_start_matches('/').to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                let found = dir.ok().and_then(|d| images::load(&d.join(images::DIR), &hash).or_else(|| images::load(&share::image_dir(&d), &hash)));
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
        .invoke_handler(tauri::generate_handler![call, take_quick, quick_show, quick_hide, quick_more, share_call, pick_backup_dir, open_backup_dir, save_image, open_link, update_holidays, take_asks, apply_system, set_scale, snooze, test_alert])
        .on_window_event(|w, e| {
            if w.label() == QUICK {
                match e {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = w.hide();
                    }
                    // 다른 곳을 누르면 닫는다. 쓰던 내용은 다시 열 때까지 남는다
                    WindowEvent::Focused(false) => {
                        let w = w.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(120));
                            if !w.is_focused().unwrap_or(true) {
                                let _ = w.hide();
                            }
                        });
                    }
                    _ => {}
                }
                return;
            }
            // 창을 닫아도 트레이에 남아 알림을 계속한다
            if let WindowEvent::CloseRequested { api, .. } = e {
                if settings(w.app_handle()).tray {
                    api.prevent_close();
                    let _ = w.hide();
                    // 사라진 것이 아님을 처음 한 번만 알린다
                    if with(&w.app_handle().state::<Shared>(), |s| s.once("tray")).unwrap_or(false) {
                        let now = chrono::Local::now().naive_local();
                        let text = "오른쪽 아래 트레이 아이콘에서 다시 열거나 끝낼 수 있습니다".into();
                        notify(w.app_handle(), &Alert { id: String::new(), date: now.date(), title: "캘린더가 계속 실행됩니다".into(), text, end: now });
                    }
                } else {
                    w.app_handle().exit(0);
                }
            }
        })
        // 창을 만든 직후에는 크기를 알 수 없는 환경이 있어, 화면을 읽은 뒤에 한 번 더 맞춘다
        .on_page_load(|view, load| {
            if load.event() == PageLoadEvent::Finished && view.label() == "main" {
                if let Some(w) = view.get_webview_window("main") {
                    zoom(&w, settings(w.app_handle()).scale);
                    let _ = fit_screen(&w);
                }
            }
        })
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let store: Shared = Arc::new(Mutex::new(
                Store::open(&dir).map_err(|e| format!("{e}\n데이터 위치: {}", dir.display())),
            ));
            app.manage(store.clone());
            app.manage(Asks::default());
            app.manage(Quick::default());
            app.manage(Mutex::new(Reminder::default()));
            let handle = app.handle().clone();
            let to = handle.clone();
            let sharing = Share::start(&dir, store.clone(), move |name| {
                let now = chrono::Local::now().naive_local();
                let text = "두 화면의 번호가 같은지 확인하세요".into();
                notify(&to, &Alert { id: "share".into(), date: now.date(), title: format!("{name} 님이 친구를 요청했습니다"), text, end: now });
            });
            app.manage::<Sharing>(Arc::new(sharing.map_err(|e| e.to_string())));
            // 설치한 뒤 처음에만 자동 시작을 켠다. 그 뒤로는 작업 관리자에서 끈 것도 존중한다
            let first = with(&store, |s| s.once("autostart")).unwrap_or(false);
            if first {
                let app = handle.clone();
                tauri::async_runtime::spawn(async move {
                    for text in apply_system(app.clone()).await {
                        ask(&app, Ask::Notice { text });
                    }
                });
            } else if let Some(text) = set_hotkey(&handle, &settings(&handle).hotkey) {
                ask(&handle, Ask::Notice { text });
            }
            tray(app)?;
            // 로그인할 때 시작했으면 창을 띄우지 않는다
            if !std::env::args().any(|a| a == HIDDEN) {
                show(&handle);
            }
            let to_ui = handle.clone();
            watch_reminders(handle);
            std::thread::spawn(move || loop {
                if let Err(e) = with(&store, Store::housekeeping) {
                    eprintln!("정리와 백업 실패: {e}");
                }
                if let Ok(Some(true)) = tauri::async_runtime::block_on(refresh_holidays(&store, false)) {
                    let _ = to_ui.emit("holidays", ());
                }
                std::thread::sleep(Duration::from_secs(30 * 60));
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("앱을 시작하지 못했습니다")
        .run(|_, e| {
            // 창이 하나도 없어도 트레이에 남는다. 종료를 고르면 code가 있다
            if let RunEvent::ExitRequested { code: None, api, .. } = e {
                api.prevent_exit();
            }
        });
}
