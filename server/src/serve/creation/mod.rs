//! Creation mode: the phone's chat-driven video/image workspace over the
//! `[creation]` video repo. amux reads the projects directly and runs one
//! headless bp per turn; cr is not involved.

pub mod agent;
pub mod cover;
pub mod events;
pub mod index;
pub mod model;
pub mod prompt;
pub mod publish;
pub mod routes;
pub mod runner;
pub mod shushu;
pub mod spec;
pub mod store;

use runner::{Notifier, RunManager};
use std::sync::OnceLock;

static MANAGER: OnceLock<Option<RunManager>> = OnceLock::new();

/// Set creation mode up from `[creation]`; `None` when it isn't configured
/// (every `/api/creation/*` route then answers 503).
pub(crate) fn init(
    cfg: Option<crate::config::CreationConfig>,
    notifier: Notifier,
    demo: bool,
) -> Option<RunManager> {
    MANAGER
        .get_or_init(|| {
            let cfg = cfg?;
            let dir = store::Store::default_dir()?;
            if let Some(hub) = dirs::home_dir()
                .filter(|_| !demo)
                .map(|h| h.join(".config/amux/creation"))
            {
                match store::import_once(&hub, &dir) {
                    Ok(0) => {}
                    Ok(n) => eprintln!("creation: 从 hub 复制了 {n} 个项目记录"),
                    Err(e) => eprintln!("creation: 复制 hub 的项目记录失败：{e}"),
                }
            }
            let (tx, _) = tokio::sync::broadcast::channel(256);
            Some(RunManager::new(
                cfg,
                store::Store::open(dir),
                tx,
                notifier,
                demo,
            ))
        })
        .clone()
}


pub(crate) fn router() -> axum::Router<crate::serve::server::AppState> {
    routes::router_with(MANAGER.get().cloned().flatten())
}
