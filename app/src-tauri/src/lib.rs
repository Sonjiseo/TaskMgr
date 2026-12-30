//! 캘린더의 핵심 로직. 화면이나 Tauri에 의존하지 않는다.

pub mod api;
mod backup;
mod db;
pub mod holidays;
pub mod images;
mod model;
pub mod remind;
mod repeat;
mod lan;
mod net;
mod search;
pub mod share;
mod store;

pub use model::*;
pub use store::Store;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(String),
    #[error("데이터베이스 오류: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("파일 오류: {0}")]
    Io(#[from] std::io::Error),
    #[error("데이터 형식 오류: {0}")]
    Json(#[from] serde_json::Error),
}

impl Error {
    pub(crate) fn invalid(message: impl Into<String>) -> Self {
        Self::Invalid(message.into())
    }
}

pub type Result<T> = std::result::Result<T, Error>;
