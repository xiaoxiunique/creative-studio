//! Creation mode: the phone's chat-driven video/image workspace over the
//! `[creation]` video repo. amux reads the projects directly and runs one
//! headless agent per turn; cr is not involved.

pub mod agent;
pub mod cover;
pub mod events;
pub(crate) mod helper;
pub mod index;
pub mod model;
pub mod prompt;
pub mod publish;
pub mod routes;
pub mod runner;
pub mod shushu;
pub mod spec;
pub mod store;

use runner::RunManager;

pub(crate) fn init(
    cfg: crate::config::CreationConfig,
    data: &std::path::Path,
    demo: bool,
) -> RunManager {
    let dir = data.join("creation");
    // Import the old hub only for pre-wizard libraries.
    if !demo && cfg.agent.is_none() {
        if let Some(hub) = dirs::home_dir().map(|h| h.join(".config/amux/creation")) {
            match store::import_once(&hub, &dir) {
                Ok(0) => {}
                Ok(n) => eprintln!("creation: 从 hub 复制了 {n} 个项目记录"),
                Err(e) => eprintln!("creation: 复制 hub 的项目记录失败：{e}"),
            }
        }
    }
    let (tx, _) = tokio::sync::broadcast::channel(256);
    RunManager::new(
        cfg,
        store::Store::open(dir),
        tx,
        std::sync::Arc::new(crate::serve::full::push::notify_creation),
        demo,
    )
}
