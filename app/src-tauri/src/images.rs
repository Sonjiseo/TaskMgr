//! 붙여넣은 이미지. 내용의 해시를 이름으로 저장하고, 본문에는 `asset://<해시>`만 넣는다.

use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use rusqlite::Connection;
use sha2::{Digest, Sha256};

use crate::{db, Error, Result, Store};

/// 데이터 폴더 안의 위치
pub const DIR: &str = "assets";
const MAX_BYTES: usize = 10 * 1024 * 1024;
/// 어디에서도 쓰지 않게 된 뒤 보관하는 기간. 편집 중이거나 되돌리기에 남은 이미지를 지킨다.
const KEEP_UNUSED: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const PREFIX: &str = "asset://";

/// 확장자나 브라우저가 알려 준 형식 대신 실제 내용을 보고 판단한다. 스크립트를 담을 수 있는 SVG는 받지 않는다.
pub(crate) fn mime(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

fn is_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// 해시 형식이 아니면 읽지 않으므로 다른 경로의 파일은 열 수 없다.
pub fn load(dir: &Path, hash: &str) -> Option<(Vec<u8>, &'static str)> {
    if !is_hash(hash) {
        return None;
    }
    let bytes = fs::read(dir.join(hash)).ok()?;
    let mime = mime(&bytes)?;
    Some((bytes, mime))
}

/// 저장된 이미지와 마지막으로 쓰인 시각
pub(crate) fn list(dir: &Path) -> Vec<(String, SystemTime)> {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries
        .filter_map(|e| {
            let name = e.file_name().into_string().ok().filter(|n| is_hash(n))?;
            Some((name, e.metadata().ok()?.modified().ok()?))
        })
        .collect()
}

/// 본문에 들어 있는 이미지
pub(crate) fn hashes(body: &str) -> impl Iterator<Item = String> + '_ {
    body.split(PREFIX).skip(1).filter_map(|rest| rest.get(..64)).filter(|h| is_hash(h)).map(Into::into)
}

/// 일정, 휴지통, 템플릿에서 쓰고 있는 이미지
pub(crate) fn used(db: &Connection) -> Result<HashSet<String>> {
    Ok(db::bodies(db)?.iter().flat_map(|b| hashes(b)).collect())
}

pub(crate) fn write(dir: &Path, hash: &str, bytes: &[u8]) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    // 쓰는 도중 꺼져도 깨진 파일이 남지 않게 한다
    let tmp = dir.join(format!("{hash}.tmp"));
    fs::write(&tmp, bytes)?;
    fs::rename(tmp, dir.join(hash))
}

pub(crate) fn copy_missing(hashes: &HashSet<String>, from: &Path, to: &Path) -> Result<()> {
    for hash in hashes.iter().filter(|h| !to.join(h).exists()) {
        // 원본이 없는 이미지 때문에 나머지 백업까지 실패하면 안 된다
        if let Some((bytes, _)) = load(from, hash) {
            write(to, hash, &bytes)?;
        }
    }
    Ok(())
}

fn touch(path: &Path) -> io::Result<()> {
    fs::File::options().write(true).open(path)?.set_modified(SystemTime::now())
}

impl Store {
    pub fn image_dir(&self) -> PathBuf {
        self.dir.join(DIR)
    }

    pub fn save_image(&self, bytes: &[u8]) -> Result<String> {
        if bytes.len() > MAX_BYTES {
            return Err(Error::invalid("이미지는 한 장에 10MB까지 넣을 수 있습니다"));
        }
        if mime(bytes).is_none() {
            return Err(Error::invalid("PNG, JPEG, WebP, GIF 이미지만 넣을 수 있습니다"));
        }
        let hash: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
        let path = self.image_dir().join(&hash);
        if path.exists() {
            touch(&path)?;
        } else {
            write(&self.image_dir(), &hash, bytes)?;
        }
        Ok(hash)
    }

    /// 쓰고 있는 이미지에는 오늘 쓰였다고 표시하고, 표시된 지 30일이 지난 것은 지운다.
    pub(crate) fn sweep_images(&self) -> Result<()> {
        let used = used(&self.db)?;
        for (hash, seen) in list(&self.image_dir()) {
            let path = self.image_dir().join(&hash);
            if used.contains(&hash) {
                touch(&path)?;
            } else if seen.elapsed().is_ok_and(|age| age > KEEP_UNUSED) {
                fs::remove_file(path)?;
            }
        }
        Ok(())
    }
}
