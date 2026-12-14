use clap::{Parser, Subcommand};

#[derive(Parser, Debug)]
#[command(name = "shizhen-server", version, about = "拾帧本机服务")]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Subcommand, Debug)]
pub enum Command {
    /// Start the server (foreground; the Mac App owns its lifetime).
    Serve {
        /// Port to listen on.
        #[arg(long, default_value_t = 8821)]
        port: u16,
        /// Bind address.
        #[arg(long, default_value = "0.0.0.0")]
        host: String,
        /// Auth token; defaults to the token file in the config directory.
        #[arg(long)]
        token: Option<String>,
    },
}
