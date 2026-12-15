//! Streaming CLI events →
//! creation updates, including the `@@` lines the output contract (see
//! `prompt::OUTPUT_CONTRACT`) asks the agent for.

const ACK: &str = "@@ack ";
const STAGE: &str = "@@stage ";
const CHANGE: &str = "@@change ";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Update {
    Session(String),
    /// Part of the restatement line, streamed before the line ends.
    AckDelta(String),
    AckDone,
    Stage(String),
    Change(String),
    /// The current message's text so far, `@@` lines removed.
    Reply(String),
    /// A stage guessed from a tool call, for agents that skip `@@stage`.
    ToolStage(String),
    /// A tool started: the agent is working, whatever it said or didn't.
    Busy,
    Error(String),
    End,
}

#[derive(Debug, Default)]
pub struct RunParser {
    /// Helpers need the raw final answer, including @@draft and @@published.
    raw: bool,
    /// The unfinished last line of assistant text.
    line: String,
    /// How much of the current `@@ack` line's content was already sent.
    ack_sent: usize,
    /// Completed non-marker lines of the current message.
    reply: Vec<String>,
    /// agy: the step the current message is, so the next response starts a
    /// new one.
    agy_step: Option<u64>,
    /// Claude's result often repeats the last assistant message.
    last_message: String,
}

impl RunParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn feed(&mut self, ndjson_line: &str) -> Vec<Update> {
        let Ok(e) = serde_json::from_str::<serde_json::Value>(ndjson_line) else {
            return Vec::new();
        };
        self.feed_value(&e)
    }

    pub(super) fn raw() -> Self {
        Self {
            raw: true,
            ..Default::default()
        }
    }

    pub(super) fn feed_value(&mut self, e: &serde_json::Value) -> Vec<Update> {
        if let Some(event) = e.get("event").and_then(|v| v.as_str()) {
            return self.feed_agy(event, e);
        }
        let s = |k: &str| e.get(k).and_then(|v| v.as_str()).map(str::to_string);
        let mut out = Vec::new();
        match e.get("type").and_then(|t| t.as_str()).unwrap_or("") {
            "system" if e["subtype"] == "init" => out.extend(s("session_id").map(Update::Session)),
            "assistant" => {
                for block in e["message"]["content"].as_array().into_iter().flatten() {
                    if block["type"] == "text" {
                        self.message(&block["text"], &mut out);
                    } else if block["type"] == "tool_use" {
                        out.push(Update::Busy);
                        let name = block["name"].as_str().unwrap_or("").to_lowercase();
                        out.extend(
                            tool_stage(&name, &block["input"]).map(|t| Update::ToolStage(t.into())),
                        );
                    }
                }
            }
            "result" => {
                if e["is_error"] == true
                    || e["subtype"]
                        .as_str()
                        .is_some_and(|t| t.starts_with("error"))
                {
                    out.push(Update::Error(
                        "Claude Code 制作失败，请检查登录和命令权限后重试".into(),
                    ));
                } else if e["result"].as_str() != Some(self.last_message.as_str()) {
                    self.message(&e["result"], &mut out);
                }
                out.push(Update::End);
            }
            "thread.started" => out.extend(s("thread_id").map(Update::Session)),
            "turn.started" => out.push(Update::Busy),
            "item.started" => {
                out.push(Update::Busy);
                let item = &e["item"];
                let tool = match item["type"].as_str() {
                    Some("command_execution") => "bash",
                    Some("file_change") => "edit",
                    _ => "",
                };
                out.extend(tool_stage(tool, item).map(|t| Update::ToolStage(t.into())));
            }
            "item.completed" if e["item"]["type"] == "agent_message" => {
                self.message(&e["item"]["text"], &mut out);
            }
            "turn.completed" => out.push(Update::End),
            "turn.failed" => out.push(Update::Error(
                "Codex 制作失败，请检查登录和命令权限后重试".into(),
            )),
            "session_info" => out.extend(s("session_id").map(Update::Session)),
            "message_start" => {
                self.flush_line(&mut out);
                self.reply.clear();
            }
            "message_update" => {
                let delta = &e["delta"];
                if delta.get("kind").and_then(|k| k.as_str()) == Some("text") {
                    if let Some(t) = delta.get("text").and_then(|t| t.as_str()) {
                        self.push_text(t, &mut out);
                    }
                }
            }
            "tool_execution_start" => {
                let name = s("name").unwrap_or_default().to_lowercase();
                out.push(Update::Busy);
                out.extend(tool_stage(&name, &e["args"]).map(|t| Update::ToolStage(t.into())));
            }
            "turn_end" => {
                if s("reason").as_deref() == Some("error") {
                    out.push(Update::Error(
                        s("error").unwrap_or_else(|| "这一轮出错了".into()),
                    ));
                }
            }
            "error" => out.push(Update::Error(
                s("message")
                    .or_else(|| s("error"))
                    .unwrap_or_else(|| "出错了".into()),
            )),
            "agent_end" => {
                self.flush_line(&mut out);
                out.push(Update::End);
            }
            _ => {}
        }
        out
    }

    /// agy: `init` names the conversation; each `step_update` is an agent
    /// response (streamed text) or a tool call; `result` ends the turn.
    fn feed_agy(&mut self, event: &str, e: &serde_json::Value) -> Vec<Update> {
        let mut out = Vec::new();
        match event {
            "init" => out.extend(
                e["conversation_id"]
                    .as_str()
                    .map(|c| Update::Session(c.to_string())),
            ),
            "step_update" => {
                let step = &e["step_update"];
                match step["step_type"].as_str() {
                    Some("agent_response") => {
                        let index = step["step_index"].as_u64();
                        if index != self.agy_step {
                            self.flush_line(&mut out);
                            self.reply.clear();
                            self.agy_step = index;
                        }
                        if let Some(t) = step["text_delta"].as_str() {
                            self.push_text(t, &mut out);
                        }
                    }
                    Some("tool") if step["state"].as_str() == Some("ACTIVE") => {
                        let name = step["tool_name"].as_str().unwrap_or_default();
                        out.push(Update::Busy);
                        out.extend(
                            tool_stage(name, &step["tool_info"]["parameters"])
                                .map(|t| Update::ToolStage(t.into())),
                        );
                    }
                    _ => {}
                }
            }
            "result" => {
                self.flush_line(&mut out);
                let r = &e["result"];
                if r["status"].as_str() != Some("SUCCESS") {
                    out.push(Update::Error(
                        r["error"].as_str().unwrap_or("这一轮出错了").to_string(),
                    ));
                }
                out.push(Update::End);
            }
            _ => {}
        }
        out
    }

    fn message(&mut self, value: &serde_json::Value, out: &mut Vec<Update>) {
        let Some(text) = value.as_str() else { return };
        self.last_message = text.to_string();
        self.reply.clear();
        self.push_text(text, out);
        self.flush_line(out);
    }

    fn push_text(&mut self, t: &str, out: &mut Vec<Update>) {
        if self.raw {
            self.reply.push(t.to_string());
            return;
        }
        let mut rest = t;
        while let Some(i) = rest.find('\n') {
            self.line.push_str(&rest[..i]);
            self.complete_line(out);
            rest = &rest[i + 1..];
        }
        self.line.push_str(rest);
        // Stream the restatement while its line is still being written.
        if let Some(content) = self.line.strip_prefix(ACK) {
            if content.len() > self.ack_sent {
                out.push(Update::AckDelta(content[self.ack_sent..].to_string()));
                self.ack_sent = content.len();
            }
        }
    }

    fn complete_line(&mut self, out: &mut Vec<Update>) {
        let line = std::mem::take(&mut self.line);
        if let Some(content) = line.strip_prefix(ACK) {
            if content.len() > self.ack_sent {
                out.push(Update::AckDelta(content[self.ack_sent..].to_string()));
            }
            out.push(Update::AckDone);
        } else if let Some(stage) = line.strip_prefix(STAGE) {
            out.push(Update::Stage(stage.trim().to_string()));
        } else if let Some(change) = line.strip_prefix(CHANGE) {
            out.push(Update::Change(change.trim().to_string()));
        } else if !line.trim_start().starts_with("@@") {
            self.reply.push(line);
            out.push(Update::Reply(self.reply_text()));
        }
        self.ack_sent = 0;
    }

    fn flush_line(&mut self, out: &mut Vec<Update>) {
        if !self.line.is_empty() {
            self.complete_line(out);
        }
    }

    pub(super) fn raw_text(&self) -> String {
        self.reply.concat()
    }

    fn reply_text(&self) -> String {
        self.reply.join("\n").trim().to_string()
    }
}

fn tool_stage(name: &str, args: &serde_json::Value) -> Option<&'static str> {
    match name {
        // bp's bash takes `command`, agy's run_command `CommandLine`.
        "bash" | "run_command" => args
            .get("command")
            .or_else(|| args.get("CommandLine"))
            .and_then(|c| c.as_str())
            .filter(|c| c.contains("bun run build") || c.contains("./build "))
            .map(|_| "渲染画面"),
        "edit"
        | "write"
        | "apply_patch"
        | "multiedit"
        | "write_to_file"
        | "write_file"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "sed_file" => Some("在改画面"),
        "read" | "grep" | "glob" | "ls" | "view_file" | "read_file" | "grep_search"
        | "find_by_name" | "list_dir" => Some("在看项目"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn text(t: &str) -> String {
        json!({"type":"message_update","delta":{"kind":"text","text":t}}).to_string()
    }

    fn feed_all(lines: &[String]) -> Vec<Update> {
        let mut p = RunParser::new();
        lines.iter().flat_map(|l| p.feed(l)).collect()
    }

    fn agy(step: serde_json::Value) -> String {
        json!({"event":"step_update","step_update":step}).to_string()
    }

    #[test]
    fn an_agy_stream_reads_like_bps() {
        let out = feed_all(&[
            json!({"event":"init","conversation_id":"C1","init":{"model":"m"}}).to_string(),
            agy(
                json!({"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"@@ack 好，我会"}),
            ),
            agy(
                json!({"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"提速\n"}),
            ),
            agy(
                json!({"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"run_command",
                "tool_info":{"name":"run_command","parameters":{"CommandLine":"bun run build x --note y"}}}),
            ),
            agy(
                json!({"step_index":2,"state":"DONE","step_type":"tool","tool_name":"run_command"}),
            ),
            "root agent idle; waiting for 1 background task(s) to finish".to_string(),
            agy(
                json!({"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"@@change 02 段提速\n做完了。"}),
            ),
            json!({"event":"result","result":{"status":"SUCCESS","response":"做完了。"}})
                .to_string(),
        ]);
        assert_eq!(
            out,
            [
                Update::Session("C1".into()),
                Update::AckDelta("好，我会".into()),
                Update::AckDelta("提速".into()),
                Update::AckDone,
                Update::Busy,
                Update::ToolStage("渲染画面".into()),
                Update::Change("02 段提速".into()),
                Update::Reply("做完了。".into()),
                Update::End,
            ]
        );
    }

    #[test]
    fn each_agy_response_is_a_new_message() {
        let out = feed_all(&[
            agy(
                json!({"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"先看看\n"}),
            ),
            agy(
                json!({"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"view_file","tool_info":{"parameters":{}}}),
            ),
            agy(
                json!({"step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"改好了\n"}),
            ),
        ]);
        assert_eq!(
            out,
            [
                Update::Reply("先看看".into()),
                Update::Busy,
                Update::ToolStage("在看项目".into()),
                Update::Reply("改好了".into()),
            ]
        );
    }

    #[test]
    fn agys_file_tools_have_their_stages() {
        let none = json!({});
        assert_eq!(tool_stage("read_file", &none), Some("在看项目"));
        assert_eq!(tool_stage("write_file", &none), Some("在改画面"));
    }

    #[test]
    fn a_failed_agy_turn_is_an_error() {
        let out = feed_all(&[
            json!({"event":"result","result":{"status":"ERROR","error":"quota exceeded"}})
                .to_string(),
        ]);
        assert_eq!(out, [Update::Error("quota exceeded".into()), Update::End]);
    }

    #[test]
    fn ack_streams_within_line() {
        let out = feed_all(&[text("@@ack 好，我会"), text("把 02 段提速\n")]);
        assert_eq!(
            out,
            [
                Update::AckDelta("好，我会".into()),
                Update::AckDelta("把 02 段提速".into()),
                Update::AckDone,
            ]
        );
    }

    #[test]
    fn ack_prefix_split_across_deltas() {
        let out = feed_all(&[text("@@a"), text("ck 好"), text("的\n")]);
        assert_eq!(
            out,
            [
                Update::AckDelta("好".into()),
                Update::AckDelta("的".into()),
                Update::AckDone
            ]
        );
    }

    #[test]
    fn stage_and_change_lines() {
        let out = feed_all(&[text(
            "@@stage 调整节奏\n@@change 02 段提速 15%\n@@change logo 停 2.5 秒\n",
        )]);
        assert_eq!(
            out,
            [
                Update::Stage("调整节奏".into()),
                Update::Change("02 段提速 15%".into()),
                Update::Change("logo 停 2.5 秒".into()),
            ]
        );
    }

    #[test]
    fn reply_strips_marker_lines() {
        let mut p = RunParser::new();
        let mut out = Vec::new();
        for l in [
            text("@@ack 好\n做完了。\n@@change 提速\n"),
            text("自检：都过了"),
            json!({"type":"agent_end"}).to_string(),
        ] {
            out.extend(p.feed(&l));
        }
        let replies: Vec<_> = out
            .iter()
            .filter_map(|u| match u {
                Update::Reply(r) => Some(r.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(replies.last().unwrap(), "做完了。\n自检：都过了");
        assert!(replies.iter().all(|r| !r.contains("@@")));
        assert_eq!(out.last(), Some(&Update::End));
    }

    #[test]
    fn no_markers_falls_back_to_tool_stages() {
        let tool = |name: &str, args: serde_json::Value| {
            json!({"type":"tool_execution_start","name":name,"args":args}).to_string()
        };
        let out = feed_all(&[
            tool("bash", json!({"command":"bun run build bxs --note x"})),
            tool("edit", json!({"path":"segments/02.mjs"})),
            tool("read", json!({"path":"brief.md"})),
            tool("bash", json!({"command":"ls"})),
        ]);
        let stages: Vec<_> = out
            .iter()
            .filter(|u| matches!(u, Update::ToolStage(_)))
            .cloned()
            .collect();
        assert_eq!(
            stages,
            [
                Update::ToolStage("渲染画面".into()),
                Update::ToolStage("在改画面".into()),
                Update::ToolStage("在看项目".into()),
            ]
        );
        assert_eq!(out.iter().filter(|u| **u == Update::Busy).count(), 4);
    }

    #[test]
    fn session_and_end_and_error() {
        let out = feed_all(&[
            json!({"type":"session_info","session_id":"S1"}).to_string(),
            json!({"type":"turn_end","reason":"error","error":"model overloaded"}).to_string(),
            json!({"type":"error","message":"boom"}).to_string(),
            json!({"type":"agent_end"}).to_string(),
        ]);
        assert_eq!(
            out,
            [
                Update::Session("S1".into()),
                Update::Error("model overloaded".into()),
                Update::Error("boom".into()),
                Update::End,
            ]
        );
    }

    #[test]
    fn ignores_garbage_lines() {
        assert!(feed_all(&[
            "not json".into(),
            "{}".into(),
            json!({"type":"turn_end","reason":"stop"}).to_string()
        ])
        .is_empty());
    }
}
