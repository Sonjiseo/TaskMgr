//! 붙여넣은 이미지를 내용 해시로 저장한다.

use std::{fs, io, path::Path};

use sha2::{Digest, Sha256};

use crate::net::hex;

pub const MAX_BYTES: usize = 10 * 1024 * 1024;

/// 확장자나 브라우저가 알려 준 형식 대신 실제 내용을 보고 판단한다. SVG는 받지 않는다.
pub fn mime(bytes: &[u8]) -> Option<&'static str> {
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

pub fn save(dir: &Path, bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > MAX_BYTES {
        return Err("이미지는 10MB까지 저장할 수 있습니다".into());
    }
    if mime(bytes).is_none() {
        return Err("PNG, JPEG, WebP, GIF 이미지만 저장할 수 있습니다".into());
    }
    let hash = hex(&Sha256::digest(bytes));
    let write = || -> io::Result<()> {
        fs::create_dir_all(dir)?;
        let path = dir.join(&hash);
        if path.exists() {
            return Ok(());
        }
        // 쓰는 도중 꺼져도 깨진 파일이 남지 않게 한다
        let tmp = dir.join(format!("{hash}.tmp"));
        fs::write(&tmp, bytes)?;
        fs::rename(tmp, path)
    };
    write().map_err(|e| format!("이미지를 저장하지 못했습니다: {e}"))?;
    Ok(hash)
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

/// 저장된 이미지 목록. 최근에 저장한 것이 앞에 온다.
pub fn list(dir: &Path) -> Vec<String> {
    let mut found: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok().filter(|n| is_hash(n))?;
            Some((e.metadata().ok()?.modified().ok()?, name))
        })
        .collect();
    found.sort_by(|a, b| b.cmp(a));
    found.into_iter().map(|(_, n)| n).collect()
}
