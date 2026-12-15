//! Prompts handed to bp: the video repo's rules (its AGENTS.md), with App
//! sources and the `@@` output contract appended.

use super::index::ProjectRef;
use super::model::Quote;
use std::path::Path;

/// What the App parses out of bp's reply (`events::RunParser`).
pub const OUTPUT_CONTRACT: &str = "【输出约定，给 App 解析用，必须遵守】
1. 动手前先单独输出一行：@@ack <用一两句大白话复述你打算怎么改、大约多久>
2. 每进入一个新阶段输出一行：@@stage <十个字以内的人话阶段，例如「调整 02、04 段节奏」「渲染画面」「合成配乐」>
3. 出新版本后，输出 2–4 行：@@change <这次改了什么，面向观众的效果，不写文件名>
4. 这些行之外照常回复；四问自检照常写在最后。";

const AGENT_RULES: &str = "遵守仓库根目录的 AGENTS.md。只动这个项目（要改 lib/ 或共用的 kits/ 先说明会影响哪些项目）。出了新版本后，按 AGENTS.md「验收 · 内容自检」逐条回答四个问题（观众能得到什么 / 是不是自嗨 / 内容是否完整 / 有没有利他），每条一两句、落到具体片段，没过的直接说。最后用一两句中文告诉用户做了什么，自检的回答放在后面。";

/// A chat can turn its topic into a 运营 plan (the ops MCP tools) instead of
/// a new version.
fn ops_note(name: &str) -> String {
    format!("例外：如果用户这次是想用小红书账号长期运营这个专题或产品（或调整已有的运营计划），就不写 brief、不改片段、不出新版本，改用 ops 工具：ops_accounts 找用户说的账号，ops_list_plans 看有没有相关计划；新建用 ops_create_plan——template 用 {name}（照这个项目的做法每天做一条），product 写专题或产品名，讲的是某个产品就找到它的源码目录填 productPath，postAt 用户没说就 20:00，direction 从这段聊天和用户的话里整理，name 取小写英文短名。调整已有计划用 ops_update_plan，排期、选题、风格上的话用 ops_tell_plan 转给计划自己的 agent。做完用一两句话告诉用户：计划在 App「运营」里看，每条视频做好后在它自己的聊天里审核。")
}

const RETRY: &str = "（上一轮没做完：中断或出错了。先看工作区里已经改了什么、builds/ 里有没有出新版本，做过的别重复，接着把剩下的做完。）\n\n";

const INTERRUPTED: &str =
    "（上一轮被打断了。先看工作区里已经改了什么，再按下面合并后的要求接着做，别重复。）\n\n";

const CIRCLED: [&str; 10] = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"];

pub fn retry_prefix() -> &'static str {
    RETRY
}

fn rel(p: &ProjectRef, root: &Path) -> String {
    p.dir
        .strip_prefix(root)
        .unwrap_or(&p.dir)
        .display()
        .to_string()
}

fn location(q: &Quote) -> String {
    let file = q.file.as_deref().unwrap_or("");
    let mut line = match q.kind.as_str() {
        "segment" => format!(
            "位置：{} · 片段 {} · {:.1}s–{:.1}s · 文件 {}",
            q.version,
            q.segment.as_deref().unwrap_or(""),
            q.t0.unwrap_or(0.0),
            q.t1.unwrap_or(0.0),
            file
        ),
        "frame" => format!("位置：{} · 成片 {:.1}s", q.version, q.at.unwrap_or(0.0)),
        "output" => format!("位置：{} · 成片 {file}", q.version),
        "image" => format!("位置：{} · 图片 {file}", q.version),
        _ => format!("位置：{} · 文案 {file}", q.version),
    };
    if let Some(img) = &q.image_path {
        line.push_str(&format!("\n截图（这一帧，用读文件工具查看）：{img}"));
    }
    line
}

fn quote_block(quotes: &[Quote]) -> String {
    if quotes.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = quotes.iter().map(location).collect();
    format!("\n\n引用的位置：\n{}", lines.join("\n"))
}

/// A starter library has a local, dependency-free entry point. Other libraries
/// keep the original build instructions, including custom kits and registry.
fn starter(root: &Path) -> bool {
    root.join("paiban-render.js").is_file()
}

const STARTER_RULES: &str = "先读作品库根目录 AGENTS.md 和项目的 brief.md。只处理这个项目，读写 story.json 和本地插图，通过 ./build 生成成片，不安装依赖，不操作账号。按目标时长安排镜头。构建成功一次即停止构建，最后简短回答。";

pub fn feedback_prompt(
    p: &ProjectRef,
    root: &Path,
    texts: &[String],
    quotes: &[Quote],
    interrupted: bool,
) -> String {
    let path = rel(p, root);
    let many = texts.len() > 1;
    let list = if many {
        texts
            .iter()
            .enumerate()
            .map(|(i, t)| format!("{} {t}", CIRCLED.get(i).copied().unwrap_or("·")))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        texts.first().cloned().unwrap_or_default()
    };
    if starter(root) {
        return format!(
            "{}[App 发来的意见] 项目 {}（{path}）\n\n意见：{list}{}\n\n{STARTER_RULES}\n把意见原话追加到 brief.md 的诉求。只修改指定段落，保留其它段落和插图，执行 `./build {} --note \"<修改说明>\"` 出下一版。\n\n{OUTPUT_CONTRACT}",
            if interrupted { INTERRUPTED } else { "" }, p.name, quote_block(quotes), p.name,
        );
    }
    format!(
        "{}[App 发来的意见] 项目 {}（{path}）{}\n\n意见：{list}{}\n\n先把意见原话按顺序追加到 {path}/brief.md 的「## 诉求」，再改对应的片段，改完运行 `bun run build {} --note \"<改了什么>\"` 出新版本。{AGENT_RULES}\n\n{}\n\n{OUTPUT_CONTRACT}",
        if interrupted { INTERRUPTED } else { "" },
        p.name,
        if many { format!("，共 {} 条，全部改完再构建一次", texts.len()) } else { String::new() },
        quote_block(quotes),
        p.name,
        ops_note(&p.name),
    )
}

/// The request itself is already in the brief written by `index::write_brief`.
/// `extra` are requests that arrived while an earlier attempt was interrupted.
pub fn create_prompt(
    p: &ProjectRef,
    root: &Path,
    quotes: &[Quote],
    extra: &[String],
    interrupted: bool,
) -> String {
    let path = rel(p, root);
    let extra = if extra.is_empty() {
        String::new()
    } else {
        let list: Vec<String> = extra
            .iter()
            .enumerate()
            .map(|(i, t)| format!("{} {t}", CIRCLED.get(i).copied().unwrap_or("·")))
            .collect();
        format!(
            "\n\n用户后来补充的要求（一并做到，不用写进 brief 的诉求）：\n{}",
            list.join("\n")
        )
    };
    if starter(root) {
        return format!(
            "{}[App 新建的项目] {}（{path}）{}{extra}\n\n{STARTER_RULES}\n用户原话和所选比例、配音详见 {path}/brief.md。请直接完成短片并执行 `./build {} --note \"初版\"`。\n\n{OUTPUT_CONTRACT}",
            if interrupted { INTERRUPTED } else { "" }, p.name, quote_block(quotes), p.name,
        );
    }
    format!(
        "{}[App 新建的项目] {}（{path}，{} 档）。{path}/brief.md 已建好，「## 诉求」里是用户原话；有「## 规格」的话，那是用户在 App 里选好的比例、配音和风格，必须照做，不要换成别的项目的做法。{}{extra}\n\n按 AGENTS.md 的「视频生成步骤」补齐 brief（关联项目、分镜表）、project.mjs、segments/，运行 `bun run registry` 更新项目索引，然后运行 `bun run build {} --note \"初版\"` 出第一版。拿不准的地方按最合理的假设做，并在回复里列出来让用户确认。{AGENT_RULES}\n\n{OUTPUT_CONTRACT}",
        if interrupted { INTERRUPTED } else { "" },
        p.name,
        p.tier,
        quote_block(quotes),
        p.name,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::creation::index::ProjectRef;
    use crate::serve::creation::model::Quote;
    use std::path::PathBuf;

    fn proj() -> (ProjectRef, PathBuf) {
        let root = PathBuf::from("/v");
        (
            ProjectRef {
                name: "bxs".into(),
                tier: "demo".into(),
                dir: root.join("projects/demo/bxs"),
            },
            root,
        )
    }

    #[test]
    fn contract_appended() {
        let (p, root) = proj();
        let f = feedback_prompt(&p, &root, &["改快一点".into()], &[], false);
        assert!(f.ends_with(OUTPUT_CONTRACT));
        assert!(f.contains("[App 发来的意见] 项目 bxs（projects/demo/bxs）"));
        assert!(f.contains("bun run build bxs --note"));
        assert!(f.contains("遵守仓库根目录的 AGENTS.md"));
        assert!(f.contains("意见：改快一点"));
        assert!(!f.contains("上一轮被打断"));
    }

    #[test]
    fn a_chat_can_turn_its_topic_into_a_plan() {
        let (p, root) = proj();
        let f = feedback_prompt(&p, &root, &["用全能薯薯把这个做成运营".into()], &[], false);
        for needle in [
            "ops_create_plan",
            "ops_accounts",
            "ops_tell_plan",
            "template 用 bxs",
        ] {
            assert!(f.contains(needle), "missing {needle}");
        }
    }

    #[test]
    fn quotes_render_locations() {
        let (p, root) = proj();
        let seg = Quote {
            kind: "segment".into(),
            version: "v011".into(),
            segment: Some("02_hook".into()),
            t0: Some(3.0),
            t1: Some(8.1),
            file: Some("segments/02_hook.mjs".into()),
            ..Default::default()
        };
        let frame = Quote {
            kind: "frame".into(),
            version: "v011".into(),
            at: Some(7.25),
            image_path: Some("/up/a.jpg".into()),
            ..Default::default()
        };
        let f = feedback_prompt(&p, &root, &["这两处改一下".into()], &[seg, frame], false);
        assert!(
            f.contains("位置：v011 · 片段 02_hook · 3.0s–8.1s · 文件 segments/02_hook.mjs"),
            "{f}"
        );
        assert!(f.contains("位置：v011 · 成片 7.2s"), "{f}");
        assert!(f.contains("截图（这一帧，用读文件工具查看）：/up/a.jpg"));
    }

    #[test]
    fn interrupted_merge_numbering() {
        let (p, root) = proj();
        let f = feedback_prompt(
            &p,
            &root,
            &["节奏加快".into(), "不对，结尾不用改".into()],
            &[],
            true,
        );
        assert!(f.starts_with("（上一轮被打断了。"));
        assert!(f.contains("① 节奏加快"));
        assert!(f.contains("② 不对，结尾不用改"));
        assert!(f.contains("共 2 条，全部改完再构建一次"));
    }

    #[test]
    fn create_prompt_mentions_build_first_version() {
        let (p, root) = proj();
        let c = create_prompt(&p, &root, &[], &[], false);
        assert!(c.contains("[App 新建的项目] bxs（projects/demo/bxs，demo 档）"));
        assert!(c.contains("bun run build bxs --note \"初版\""));
        assert!(c.ends_with(OUTPUT_CONTRACT));
        assert!(c.contains("「## 规格」"), "{c}");
        // The registry is generated now; AGENTS.md has no table to edit.
        assert!(c.contains("bun run registry"), "{c}");
        assert!(!c.contains("登记表"), "{c}");
        assert!(!c.contains("SOP"), "a try is not a template: {c}");
    }

    #[test]
    fn retry_prefix_is_crs() {
        assert!(retry_prefix().starts_with("（上一轮没做完：中断或出错了。"));
    }
}
