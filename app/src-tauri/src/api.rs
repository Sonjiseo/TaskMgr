//! 화면에서 부르는 명령. 이름과 JSON 인자를 받아 JSON을 돌려준다.

use std::path::PathBuf;

use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{Category, EventInput, Result, Scope, Settings, Store, Task, Template};

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum Command {
    /// 화면을 그리는 데 필요한 모든 것
    Load { from: NaiveDate, to: NaiveDate },
    CreateEvent { event: EventInput },
    UpdateEvent { id: String, date: NaiveDate, scope: Scope, event: EventInput },
    SetBody { id: String, date: NaiveDate, body: String },
    DeleteEvent { id: String, date: NaiveDate, scope: Scope },
    RestoreEvent { id: String },
    Purge { ids: Vec<String> },
    AddTask { task: Task },
    SetTask { task: Task },
    DeleteTask { id: String },
    /// 제목, 장소, 본문, 카테고리 이름에서 찾는다
    Search { q: String },
    /// 전에 쓴 장소
    Places,
    AddCategory { name: String, color: String },
    SetCategory { category: Category },
    MoveCategory { id: String, by: isize },
    DeleteCategory { id: String },
    AddTemplate { template: Template },
    SetTemplate { template: Template },
    DeleteTemplate { id: String },
    /// 이름이 없으면 원래대로, 빈 이름이면 쉬지 않는 날로 바꾼다
    SetHoliday { day: NaiveDate, name: Option<String> },
    ImportHolidays { text: String },
    SetSettings { settings: Settings },
    Undo,
    Redo,
    Backups,
    BackupNow,
    RestoreBackup { name: String },
    SetBackupDir { dir: PathBuf },
}

pub fn run(store: &mut Store, command: Command) -> Result<Value> {
    use Command::*;
    Ok(match command {
        Load { from, to } => json!({
            "settings": store.settings()?,
            "categories": store.categories()?,
            "counts": store.counts()?,
            "events": store.occurrences(from, to)?,
            "tasks": store.tasks(from, to)?,
            "trash": store.trash()?,
            "templates": store.templates()?,
            "holidays": store.holidays()?,
        }),
        CreateEvent { event } => json!(store.create_event(event)?),
        UpdateEvent { id, date, scope, event } => json!(store.update_event(&id, date, scope, event)?),
        SetBody { id, date, body } => json!(store.set_body(&id, date, &body)?),
        DeleteEvent { id, date, scope } => json!(store.delete_event(&id, date, scope)?),
        RestoreEvent { id } => json!(store.restore_event(&id)?),
        Purge { ids } => json!(store.purge(&ids)?),
        AddTask { task } => json!(store.add_task(&task)?),
        SetTask { task } => json!(store.set_task(&task)?),
        DeleteTask { id } => json!(store.delete_task(&id)?),
        Search { q } => json!(store.search(&q)?),
        Places => json!(store.places()?),
        AddCategory { name, color } => json!(store.add_category(&name, &color)?),
        SetCategory { category } => json!(store.set_category(&category)?),
        MoveCategory { id, by } => json!(store.move_category(&id, by)?),
        DeleteCategory { id } => json!(store.delete_category(&id)?),
        AddTemplate { template } => json!(store.add_template(&template)?),
        SetTemplate { template } => json!(store.set_template(&template)?),
        DeleteTemplate { id } => json!(store.delete_template(&id)?),
        SetHoliday { day, name } => json!(store.set_holiday(day, name.as_deref())?),
        ImportHolidays { text } => json!(store.import_holidays(&text)?),
        SetSettings { settings } => json!(store.set_settings(&settings)?),
        Undo => json!(store.undo()?),
        Redo => json!(store.redo()?),
        Backups => json!(store.backups()?),
        BackupNow => json!(store.backup_now()?),
        RestoreBackup { name } => json!(store.restore_backup(&name)?),
        SetBackupDir { dir } => json!(store.set_backup_dir(&dir)?),
    })
}
