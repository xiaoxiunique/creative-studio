mod cli;
mod config;
mod serve;

use anyhow::Result;
use clap::Parser;
use cli::{Cli, Command};

fn raise_open_file_limit() {
    let mut lim = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) != 0 {
            return;
        }
        let want = lim.rlim_max.min(10_240);
        if lim.rlim_cur < want {
            lim.rlim_cur = want;
            let _ = libc::setrlimit(libc::RLIMIT_NOFILE, &lim);
        }
    }
}

fn main() -> Result<()> {
    let parsed = Cli::parse();
    config::load_env_file();
    raise_open_file_limit();

    match parsed.command {
        Command::Serve { port, host, token } => {
            config::ensure_config()?;
            let token = config::resolve_token(token.as_deref())?;
            let rt = tokio::runtime::Runtime::new()?;
            rt.block_on(serve::server::run_server(&host, port, &token));
            Ok(())
        }
    }
}
