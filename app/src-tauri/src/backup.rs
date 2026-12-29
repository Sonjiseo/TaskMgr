//! 자동 백업과 복원

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use chrono::Local;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use crate::{db, images, Error, Result, Store};

const KEEP: usize = 14;
/// 백업 폴더 안에서 이미지를 모아 두는 곳. 백업끼리 같은 이미지는 한 번만 저장한다.
const IMAGES: &str = "images";
/// 하루 한 번 만드는 백업: `calendar-2027-01-05.db`
const DAILY: usize = "calendar-2027-01-05.db".len();

#[derive(Debug, Serialize)]
pub struct Backup {
    pub name: String,
    pub daily: bool,
    pub bytes: u64,
    /// 만든 시각. 예: `2027-01-05T09:30`
    pub at: String,
}

#[derive(Debug, Serialize)]
pub struct Backups {
    pub dir: PathBuf,
    pub list: Vec<Backup>,
}

/// 앱이 만든 이름만 인정한다. 경로 구분자가 들어갈 수 없으므로 다른 파일은 가리킬 수 없다.
fn is_ours(name: &str) -> bool {
    name.strip_prefix("calendar-")
        .and_then(|n| n.strip_suffix(".db"))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit() || b == b'-'))
}

impl Store {
    fn backup_dir(&self) -> Result<PathBuf> {
        Ok(db::meta(&self.db, "backup_dir")?.map_or_else(|| self.dir.join("backups"), Into::into))
    }

    pub fn set_backup_dir(&mut self, dir: &Path) -> Result<()> {
        if !dir.is_absolute() {
            return Err(Error::invalid("백업 폴더의 전체 경로가 필요합니다"));
        }
        fs::create_dir_all(dir)?;
        let old = self.backup_dir()?;
        db::set_meta(&self.db, "backup_dir", &dir.to_string_lossy())?;
        // 쓸 수 없는 폴더라면 원래대로 되돌린다
        self.backup_now().map(|_| ()).inspect_err(|_| {
            let _ = db::set_meta(&self.db, "backup_dir", &old.to_string_lossy());
        })
    }

    pub fn backups(&self) -> Result<Backups> {
        let dir = self.backup_dir()?;
        let mut list: Vec<Backup> = fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().into_string().ok().filter(|n| is_ours(n))?;
                let meta = e.metadata().ok()?;
                let at = chrono::DateTime::<Local>::from(meta.modified().ok()?);
                let at = at.format(crate::wall::FORMAT).to_string();
                Some(Backup { daily: name.len() == DAILY, bytes: meta.len(), at, name })
            })
            .collect();
        list.sort_by(|a, b| (&b.at, &b.name).cmp(&(&a.at, &a.name)));
        Ok(Backups { dir, list })
    }

    pub fn backup_now(&self) -> Result<String> {
        self.write_backup(&Local::now().format("calendar-%Y-%m-%d-%H%M%S%3f.db").to_string())
    }

    pub(crate) fn backup_daily(&self) -> Result<()> {
        let name = Local::now().format("calendar-%Y-%m-%d.db").to_string();
        if !self.backup_dir()?.join(&name).exists() {
            self.write_backup(&name)?;
        }
        Ok(())
    }

    fn write_backup(&self, name: &str) -> Result<String> {
        let dir = self.backup_dir()?;
        fs::create_dir_all(&dir)?;
        // 다 쓴 뒤에 이름을 바꿔, 도중에 꺼져도 깨진 백업이 남지 않게 한다
        let tmp = dir.join(format!("{name}.tmp"));
        let _ = fs::remove_file(&tmp);
        self.db.execute("VACUUM INTO ?1", [tmp.to_string_lossy()])?;
        // 이미지를 먼저 복사해, 백업이 보이면 그 이미지도 반드시 있게 한다
        images::copy_missing(&images::used(&self.db)?, &self.image_dir(), &dir.join(IMAGES))?;
        fs::rename(&tmp, dir.join(name))?;
        // 자동 백업과 직접 만든 백업을 따로 세어, 서로를 밀어내지 않게 한다
        for daily in [true, false] {
            for old in self.backups()?.list.iter().filter(|b| b.daily == daily).skip(KEEP) {
                let _ = fs::remove_file(dir.join(&old.name));
            }
        }
        self.sweep_backup_images(&dir);
        Ok(name.into())
    }

    /// 남아 있는 백업 어디에서도 쓰지 않는 이미지를 지운다. 백업을 하나라도 읽지 못하면 아무것도 지우지 않는다.
    fn sweep_backup_images(&self, dir: &Path) {
        let used = || -> Result<HashSet<String>> {
            let mut all = HashSet::new();
            for b in self.backups()?.list {
                let flags = OpenFlags::SQLITE_OPEN_READ_ONLY;
                all.extend(images::used(&Connection::open_with_flags(dir.join(b.name), flags)?)?);
            }
            Ok(all)
        };
        if let Ok(used) = used() {
            for (hash, _) in images::list(&dir.join(IMAGES)) {
                if !used.contains(&hash) {
                    let _ = fs::remove_file(dir.join(IMAGES).join(hash));
                }
            }
        }
    }

    /// 지금 상태를 먼저 백업한 뒤, 고른 백업으로 바꾼다.
    pub fn restore_backup(&mut self, name: &str) -> Result<()> {
        if !is_ours(name) {
            return Err(Error::invalid("백업 파일 이름이 올바르지 않습니다"));
        }
        let dir = self.backup_dir()?;
        let broken = || Error::invalid("백업 파일이 손상되었거나 이 앱의 백업이 아닙니다");
        let source = Connection::open_with_flags(dir.join(name), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let id: i32 = source
            .pragma_query_value(None, "application_id", |r| r.get(0))
            .map_err(|_| broken())?;
        let check: String = source
            .pragma_query_value(None, "integrity_check", |r| r.get(0))
            .map_err(|_| broken())?;
        if id != db::APP_ID || check != "ok" {
            return Err(broken());
        }
        if db::version(&source)? > db::latest() {
            return Err(Error::invalid("더 새로운 버전의 앱에서 만든 백업입니다"));
        }
        let safety = self.backup_now()?;
        debug_assert_ne!(safety, name);
        // 예전 버전의 백업에 없는 표를 가리키는 트리거가 남으면 데이터를 읽지 못한다
        db::drop_triggers(&self.db)?;
        let copied = rusqlite::backup::Backup::new(&source, &mut self.db)
            .and_then(|b| b.run_to_completion(1000, std::time::Duration::ZERO, None));
        self.prepare()?;
        copied?;
        images::copy_missing(&images::used(&self.db)?, &dir.join(IMAGES), &self.image_dir())?;
        db::set_meta(&self.db, "backup_dir", &dir.to_string_lossy())
    }
}
