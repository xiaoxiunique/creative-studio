//! `/mcp/ops`: plans as MCP tools, so an agent sets a plan up from what the
//! user said — product, code, account, template — instead of the user filling
//! a form. Reached by `amux mcp-stdio ops`.

use super::{check_plan, load_plan, plans, save_plan, Ops, PlanConfig};
use crate::serve::creation::shushu::XhsAccount;
use serde_json::{json, Value};

/// The MCP revision this endpoint speaks. Echoed back on `initialize`.
const PROTOCOL_VERSION: &str = "2025-06-18";

/// What a new plan's agent is told first.
const FIRST_WEEK: &str = "按大方向排第一周（明天起 7 天）。";
/// What a new topic's agent is told first.
const FIRST_DAY: &str = "先给已经发过的作品补好 categories.json，再按定位和数据排明天的几条。";

const FIELDS: &str = "name 小写英文短名（a-z0-9-）；product 产品名或选题名；productPath 产品源码目录（讲某个产品时填，要存在；专题不对应产品就不填）；template 视频仓库 projects/ 里照着做的项目名。选题（发抖音、视频号等多个平台、每天几条）给 accounts（[{platform, accountId}]，每个平台一个，来自 ops_accounts）、positioning 定位、voice 音色、perDay 每天几条、slots 发布时段 {weekday:[HH:MM…], weekend:[…]}、shortSlots 其中发 1–3 分钟短视频的时段（同样格式，要在 slots 里）、categories 题材类别、autoPublish 是否不经确认自动发；只发一个小红书号、每天一条的老式计划给 accountId、postAt、direction";

fn tools() -> Value {
    let plan_props = json!({
        "name": {"type": "string"},
        "product": {"type": "string"},
        "productPath": {"type": "string"},
        "accountId": {"type": "string"},
        "postAt": {"type": "string"},
        "template": {"type": "string"},
        "direction": {"type": "string"},
        "accounts": {"type": "array", "items": {"type": "object", "properties": {
            "platform": {"type": "string"}, "accountId": {"type": "string"}}}},
        "positioning": {"type": "string"},
        "voice": {"type": "string"},
        "perDay": {"type": "integer"},
        "slots": {"type": "object", "properties": {
            "weekday": {"type": "array", "items": {"type": "string"}},
            "weekend": {"type": "array", "items": {"type": "string"}}}},
        "shortSlots": {"type": "object", "properties": {
            "weekday": {"type": "array", "items": {"type": "string"}},
            "weekend": {"type": "array", "items": {"type": "string"}}}},
        "categories": {"type": "array", "items": {"type": "string"}},
        "autoPublish": {"type": "boolean"},
        "planAt": {"type": "string"},
        "hot": {"type": "boolean", "description": "开了以后热点雷达每天最多给它加一条热点视频，不占常规时段"},
    });
    json!([
        {"name": "ops_list_plans", "description": "列出所有运营计划和它们每天的状态。",
         "inputSchema": {"type": "object", "properties": {}}},
        {"name": "ops_get_plan", "description": "看一个运营计划：配置、每天的排期和状态、对话。",
         "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]}},
        {"name": "ops_accounts", "description": "薯薯里各平台（小红书、抖音、视频号、哔哩哔哩、YouTube）的账号，带 platform；selectable 为 true 的才能发。",
         "inputSchema": {"type": "object", "properties": {}}},
        {"name": "ops_create_plan",
         "description": format!("新建运营计划或选题。运营时钟开启时，建好后会开始排期。{FIELDS}。昵称从账号取。"),
         "inputSchema": {"type": "object", "properties": plan_props,
                         "required": ["name", "product", "template"]}},
        {"name": "ops_tell_plan",
         "description": "把用户对一个运营计划的话转给它自己的 agent（比如「下周多讲迁移」「标题别太长」）。它在忙就稍后再说。",
         "inputSchema": {"type": "object",
                         "properties": {"name": {"type": "string"}, "text": {"type": "string"}},
                         "required": ["name", "text"]}},
        {"name": "ops_update_plan",
         "description": format!("改运营计划，只改给出的字段（name 定位，不能改）。{FIELDS}。已确认的日子仍发到确认时的账号。"),
         "inputSchema": {"type": "object", "properties": plan_props, "required": ["name"]}},
    ])
}

/// One JSON-RPC message; `None` for a notification.
pub async fn handle(ops: &Ops, message: Value) -> Option<Value> {
    let method = message["method"].as_str().unwrap_or("");
    if method.starts_with("notifications/") {
        return None;
    }
    let id = message.get("id").cloned().unwrap_or(Value::Null);
    let result = match method {
        "initialize" => json!({
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "amux-ops", "version": env!("CARGO_PKG_VERSION") },
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => {
            let name = message["params"]["name"].as_str().unwrap_or("");
            let args = &message["params"]["arguments"];
            match call(ops, name, args).await {
                Ok(v) => json!({ "content": [{ "type": "text", "text": v.to_string() }] }),
                Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
            }
        }
        other => {
            return Some(json!({ "jsonrpc": "2.0", "id": id,
                "error": { "code": -32601, "message": format!("method not found: {other}") } }))
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

async fn call(ops: &Ops, tool: &str, args: &Value) -> Result<Value, String> {
    match tool {
        "ops_list_plans" => Ok(json!(plans(ops.root())
            .iter()
            .map(|p| ops.summary(p))
            .collect::<Vec<_>>())),
        "ops_get_plan" => {
            let name = args["name"].as_str().unwrap_or("");
            let plan = load_plan(ops.root(), name).ok_or(format!("没有叫 {name} 的运营计划"))?;
            Ok(ops.detail(&plan))
        }
        "ops_accounts" => Ok(json!(accounts(ops).await?)),
        "ops_create_plan" => create(ops, args).await,
        "ops_update_plan" => update(ops, args).await,
        "ops_tell_plan" => {
            let name = args["name"].as_str().unwrap_or("");
            let text = args["text"].as_str().unwrap_or("").trim();
            if text.is_empty() {
                return Err("text 是空的".into());
            }
            ops.say(name, super::agent::Ask::Talk(text.into()))?;
            Ok(json!({ "ok": true, "note": "它在干活，做完会在运营里回复" }))
        }
        other => Err(format!("没有这个工具：{other}")),
    }
}

const PLATFORMS: [&str; 8] = [
    "xiaohongshu",
    "douyin",
    "channels",
    "bilibili",
    "youtube",
    "kuaishou",
    "toutiao",
    "weibo",
];

/// Every platform's accounts in 薯薯 (a platform that fails to list is left out).
async fn accounts(ops: &Ops) -> Result<Vec<XhsAccount>, String> {
    let shushu = ops
        .mgr()
        .shushu()
        .map_err(|_| crate::serve::creation::shushu::MCP_SETUP.to_string())?;
    let mut all = Vec::new();
    for p in PLATFORMS {
        if let Ok(list) = shushu.accounts_on(p).await {
            all.extend(list.into_iter().filter(|a| a.platform == p));
        }
    }
    Ok(all)
}

/// The account to post from, which must be able to post now.
async fn account(ops: &Ops, id: &str) -> Result<XhsAccount, String> {
    let all = accounts(ops).await?;
    let a = all
        .into_iter()
        .find(|a| a.account_id == id)
        .ok_or(format!("薯薯里没有账号 {id}，先用 ops_accounts 看看"))?;
    if !a.selectable {
        return Err(format!(
            "账号「{}」现在不能发（{}）",
            a.nickname, a.status_label
        ));
    }
    Ok(a)
}

/// Check what an agent can get wrong but a form would not have let through.
fn check(plan: &PlanConfig) -> Result<(), String> {
    check_plan(plan)?;
    if !plan.product_path.is_empty() && !std::path::Path::new(&plan.product_path).is_dir() {
        return Err(format!("产品源码目录不存在：{}", plan.product_path));
    }
    Ok(())
}

async fn create(ops: &Ops, args: &Value) -> Result<Value, String> {
    let mut v = args.clone();
    v["nickname"] = json!("");
    let mut plan: PlanConfig =
        serde_json::from_value(v).map_err(|e| format!("参数不全：{e}。{FIELDS}"))?;
    if load_plan(ops.root(), &plan.name).is_some() {
        return Err(format!(
            "已经有叫 {} 的计划了；要改它用 ops_update_plan",
            plan.name
        ));
    }
    if plan.accounts.is_empty() {
        plan.nickname = account(ops, &plan.account_id).await?.nickname;
    } else {
        for a in plan.accounts.iter_mut() {
            a.nickname = account(ops, &a.account_id).await?.nickname;
        }
    }
    check(&plan)?;
    save_plan(ops.root(), &plan).map_err(|e| e.to_string())?;
    let first = if plan.accounts.is_empty() {
        FIRST_WEEK
    } else {
        FIRST_DAY
    };
    if ops.enabled() {
        ops.say(&plan.name, super::agent::Ask::Talk(first.into()))?;
    }
    Ok(ops.summary(&plan))
}

async fn update(ops: &Ops, args: &Value) -> Result<Value, String> {
    let name = args["name"].as_str().unwrap_or("");
    let old = load_plan(ops.root(), name).ok_or(format!("没有叫 {name} 的运营计划"))?;
    let mut v = serde_json::to_value(&old).map_err(|e| e.to_string())?;
    for key in [
        "product",
        "productPath",
        "accountId",
        "postAt",
        "template",
        "direction",
        "accounts",
        "positioning",
        "voice",
        "perDay",
        "slots",
        "shortSlots",
        "categories",
        "autoPublish",
        "planAt",
        "hot",
    ] {
        if let Some(x) = args.get(key).filter(|x| !x.is_null()) {
            v[key] = x.clone();
        }
    }
    let mut plan: PlanConfig = serde_json::from_value(v).map_err(|e| e.to_string())?;
    if plan.account_id != old.account_id {
        plan.nickname = account(ops, &plan.account_id).await?.nickname;
    }
    if plan.accounts != old.accounts {
        for a in plan.accounts.iter_mut() {
            a.nickname = account(ops, &a.account_id).await?.nickname;
        }
    }
    check(&plan)?;
    save_plan(ops.root(), &plan).map_err(|e| e.to_string())?;
    ops.forget_dropped_platforms(&plan);
    // Turning the switch off this way reopens confirmations too.
    if old.auto_publish && !plan.auto_publish {
        ops.set_auto_publish(&plan.name, false)?;
    }
    Ok(json!(plan))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::creation::runner::noop_notifier;
    use crate::serve::creation::shushu::fake::{fake, text};
    use crate::serve::ops::load_plan;
    use crate::serve::ops::routes::tests::{serve_full, Srv};
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;

    /// A bp that logs its argv and answers 好的.
    fn fake_bp(dir: &std::path::Path) -> String {
        let script = dir.join("tools-bp.sh");
        std::fs::write(
            &script,
            format!(
                r#"#!/bin/sh
printf '%s\n' "$@" >> "{d}/tools-argv.txt"; echo --- >> "{d}/tools-argv.txt"
printf '%s\n' '{{"type":"message_update","delta":{{"kind":"text","text":"好的"}}}}'
"#,
                d = dir.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script.display().to_string()
    }

    async fn serve(dir: &std::path::Path) -> Srv {
        let (url, _) = fake(|name, args| match (name, args["platform"].as_str()) {
            ("list_accounts", Some("douyin")) => text(json!([
                {"accountId": "douyin:1", "platform": "douyin", "nickname": "全占说",
                 "status": "ok", "statusLabel": "正常"}])),
            ("list_accounts", Some("channels")) => text(json!([
                {"accountId": "channels:2", "platform": "channels", "nickname": "全占说",
                 "status": "ok", "statusLabel": "正常"}])),
            ("list_accounts", Some("xiaohongshu") | None) => text(json!([
                {"accountId": "xhs:b", "platform": "xiaohongshu", "nickname": "全能薯薯",
                 "status": "ok", "statusLabel": "正常"},
                {"accountId": "xhs:old", "platform": "xiaohongshu", "nickname": "旧号",
                 "status": "expired", "statusLabel": "已过期"}
            ])),
            ("list_accounts", _) => text(json!([])),
            _ => panic!("unexpected tool {name}"),
        })
        .await;
        serve_full(fake_bp(dir), Some(url), noop_notifier()).await
    }

    async fn call(s: &Srv, tool: &str, args: Value) -> Value {
        s.http
            .post(format!("{}/mcp/ops", s.base))
            .bearer_auth("t")
            .json(&json!({"jsonrpc": "2.0", "id": 7, "method": "tools/call",
                          "params": {"name": tool, "arguments": args}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()["result"]
            .clone()
    }

    fn says(result: &Value) -> String {
        result["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .to_string()
    }

    fn new_plan(product_path: &std::path::Path) -> Value {
        json!({"name": "bxs", "product": "搬小书", "productPath": product_path,
               "accountId": "xhs:b", "postAt": "20:00", "template": "bxs-shorts",
               "direction": "一天讲一个功能"})
    }

    #[tokio::test]
    async fn a_topic_is_created_with_its_accounts() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        let all = call(&s, "ops_accounts", json!({})).await;
        let listed: Value = serde_json::from_str(&says(&all)).unwrap();
        let platforms: Vec<&str> = listed
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["platform"].as_str().unwrap())
            .collect();
        assert!(
            platforms.contains(&"douyin") && platforms.contains(&"channels"),
            "{listed}"
        );
        let r = call(
            &s,
            "ops_create_plan",
            json!({"name": "qz", "product": "全占说", "template": "p-x",
                   "positioning": "一口气讲清楚",
                   "accounts": [{"platform": "douyin", "accountId": "douyin:1"},
                                {"platform": "channels", "accountId": "channels:2"}],
                   "perDay": 4,
                   "slots": {"weekday": ["12:00", "17:30", "20:00", "21:45"],
                             "weekend": ["10:30", "15:00", "20:00", "22:00"]}}),
        )
        .await;
        assert!(r["isError"].is_null(), "{}", says(&r));
        let plan = load_plan(s.ops.root(), "qz").unwrap();
        assert_eq!(plan.accounts.len(), 2);
        assert_eq!(plan.accounts[0].nickname, "全占说");
        assert_eq!(plan.positioning, "一口气讲清楚");
        let r = call(
            &s,
            "ops_update_plan",
            json!({"name": "qz", "autoPublish": true}),
        )
        .await;
        assert!(r["isError"].is_null(), "{}", says(&r));
        assert!(load_plan(s.ops.root(), "qz").unwrap().auto_publish);
    }

    #[tokio::test]
    async fn the_tools_need_the_token() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        let r = s
            .http
            .post(format!("{}/mcp/ops", s.base))
            .json(&json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 401);
    }

    #[tokio::test]
    async fn the_tools_are_listed() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        let v: Value = s
            .http
            .post(format!("{}/mcp/ops", s.base))
            .bearer_auth("t")
            .json(&json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let names: Vec<&str> = v["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        for n in [
            "ops_tell_plan",
            "ops_list_plans",
            "ops_get_plan",
            "ops_create_plan",
            "ops_update_plan",
            "ops_accounts",
        ] {
            assert!(names.contains(&n), "missing {n} in {names:?}");
        }
    }

    #[tokio::test]
    async fn accounts_are_the_xiaohongshu_ones_that_can_post() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        let r = call(&s, "ops_accounts", json!({})).await;
        let list: Value = serde_json::from_str(&says(&r)).unwrap();
        assert_eq!(list[0]["accountId"], "xhs:b");
        assert_eq!(list[0]["nickname"], "全能薯薯");
        assert_eq!(list[0]["selectable"], true);
        assert_eq!(list[1]["selectable"], false);
    }

    #[tokio::test]
    async fn creating_a_plan_takes_the_nickname_from_shushu_and_wakes_its_agent() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        let r = call(&s, "ops_create_plan", new_plan(tmp.path())).await;
        assert!(r["isError"].is_null(), "{r}");
        let plan = load_plan(s.ops.root(), "bxs").unwrap();
        assert_eq!(plan.nickname, "全能薯薯");
        assert_eq!(plan.post_at, "20:00");
        for _ in 0..300 {
            if !s.ops.agent_busy("bxs") && s.ops.state("bxs").messages.len() == 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let argv = std::fs::read_to_string(tmp.path().join("tools-argv.txt")).unwrap();
        assert!(argv.contains("排第一周"), "{argv}");
    }

    #[tokio::test]
    async fn a_plan_is_not_created_over_one_or_with_what_is_not_there() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        assert!(call(&s, "ops_create_plan", new_plan(tmp.path())).await["isError"].is_null());
        let again = call(&s, "ops_create_plan", new_plan(tmp.path())).await;
        assert_eq!(again["isError"], true);
        assert!(says(&again).contains("ops_update_plan"), "{again}");

        let mut other = new_plan(tmp.path());
        other["name"] = json!("other");
        other["accountId"] = json!("xhs:old");
        let r = call(&s, "ops_create_plan", other.clone()).await;
        assert_eq!(r["isError"], true, "an expired account cannot post");
        other["accountId"] = json!("xhs:b");
        other["productPath"] = json!(tmp.path().join("nope"));
        let r = call(&s, "ops_create_plan", other.clone()).await;
        assert_eq!(r["isError"], true, "the code must exist");
        other["productPath"] = json!(tmp.path());
        other["postAt"] = json!("8点");
        let r = call(&s, "ops_create_plan", other).await;
        assert_eq!(r["isError"], true);
        assert!(load_plan(s.ops.root(), "other").is_none());
    }

    #[tokio::test]
    async fn updating_a_plan_changes_only_what_is_given() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        call(&s, "ops_create_plan", new_plan(tmp.path())).await;
        let r = call(
            &s,
            "ops_update_plan",
            json!({"name": "bxs", "postAt": "21:30"}),
        )
        .await;
        assert!(r["isError"].is_null(), "{r}");
        let plan = load_plan(s.ops.root(), "bxs").unwrap();
        assert_eq!(plan.post_at, "21:30");
        assert_eq!(plan.direction, "一天讲一个功能");
        let r = call(
            &s,
            "ops_update_plan",
            json!({"name": "bxs", "accountId": "xhs:old"}),
        )
        .await;
        assert_eq!(r["isError"], true);
        assert_eq!(load_plan(s.ops.root(), "bxs").unwrap().account_id, "xhs:b");
        let r = call(
            &s,
            "ops_update_plan",
            json!({"name": "nope", "postAt": "21:00"}),
        )
        .await;
        assert_eq!(r["isError"], true);
    }

    #[tokio::test]
    async fn update_turns_hot_on() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        call(&s, "ops_create_plan", new_plan(tmp.path())).await;
        assert!(!load_plan(s.ops.root(), "bxs").unwrap().hot);
        let r = call(&s, "ops_update_plan", json!({"name": "bxs", "hot": true})).await;
        assert!(r["isError"].is_null(), "{r}");
        assert!(load_plan(s.ops.root(), "bxs").unwrap().hot);
    }

    #[tokio::test]
    async fn listing_and_getting_show_plans_and_days() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        call(&s, "ops_create_plan", new_plan(tmp.path())).await;
        let list: Value =
            serde_json::from_str(&says(&call(&s, "ops_list_plans", json!({})).await)).unwrap();
        assert_eq!(list[0]["plan"]["name"], "bxs");
        let one: Value = serde_json::from_str(&says(
            &call(&s, "ops_get_plan", json!({"name": "bxs"})).await,
        ))
        .unwrap();
        assert_eq!(one["plan"]["nickname"], "全能薯薯");
        assert!(one["items"].is_array());
    }

    #[tokio::test]
    async fn a_topic_plan_needs_no_product_code() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        let mut topic = new_plan(tmp.path());
        topic["name"] = json!("wx-tips");
        topic["product"] = json!("微信隐藏技巧");
        topic.as_object_mut().unwrap().remove("productPath");
        let r = call(&s, "ops_create_plan", topic).await;
        assert!(r["isError"].is_null(), "{r}");
        assert_eq!(load_plan(s.ops.root(), "wx-tips").unwrap().product_path, "");
    }

    #[tokio::test]
    async fn telling_a_plan_wakes_its_agent_with_the_words() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve(tmp.path()).await;
        call(&s, "ops_create_plan", new_plan(tmp.path())).await;
        for _ in 0..300 {
            if !s.ops.agent_busy("bxs") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let r = call(
            &s,
            "ops_tell_plan",
            json!({"name": "bxs", "text": "下周多讲迁移"}),
        )
        .await;
        assert!(r["isError"].is_null(), "{r}");
        let st = s.ops.state("bxs");
        assert!(st
            .messages
            .iter()
            .any(|m| m.role == "user" && m.text == "下周多讲迁移"));
        let r = call(&s, "ops_tell_plan", json!({"name": "nope", "text": "x"})).await;
        assert_eq!(r["isError"], true);
    }
}
