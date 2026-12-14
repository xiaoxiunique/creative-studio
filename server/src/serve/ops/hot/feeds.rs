//! The hot lists the radar reads, none of which needs a login.

use serde::Serialize;
use serde_json::Value;

/// One line of a hot list.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Headline {
    /// `toutiao`, `baidu`, `zhihu` or `wscn`.
    pub source: &'static str,
    pub title: String,
    pub url: String,
    /// How hot the list says it is, as it says it.
    pub heat: String,
}

const TOUTIAO: &str = "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc";
const BAIDU: &str = "https://top.baidu.com/api/board?platform=wise&tab=realtime";
const ZHIHU: &str = "https://api.zhihu.com/topstory/hot-list?limit=30";
const WSCN: &str =
    "https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=30";
/// Lines kept from each list.
const KEEP: usize = 30;
const UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0 Safari/537.36";

fn s(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn items(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn line(source: &'static str, title: String, url: String, heat: String) -> Option<Headline> {
    (!title.is_empty() && url.starts_with("https://")).then_some(Headline {
        source,
        title,
        url,
        heat,
    })
}

/// 今日头条热榜.
pub fn parse_toutiao(v: &Value) -> Vec<Headline> {
    items(&v["data"])
        .iter()
        .filter_map(|x| line("toutiao", s(&x["Title"]), s(&x["Url"]), s(&x["HotValue"])))
        .take(KEEP)
        .collect()
}

/// 百度热搜; the pinned line on top is not news.
pub fn parse_baidu(v: &Value) -> Vec<Headline> {
    items(&v["data"]["cards"][0]["content"][0]["content"])
        .iter()
        .filter(|x| !matches!(&x["isTop"], Value::Bool(true)) && s(&x["isTop"]) != "true")
        .filter_map(|x| line("baidu", s(&x["word"]), s(&x["url"]), s(&x["index"])))
        .take(KEEP)
        .collect()
}

/// 知乎热榜: questions, linked on the web site.
pub fn parse_zhihu(v: &Value) -> Vec<Headline> {
    items(&v["data"])
        .iter()
        .filter_map(|x| {
            let id = s(&x["target"]["id"]);
            line(
                "zhihu",
                s(&x["target"]["title"]),
                format!("https://www.zhihu.com/question/{id}"),
                s(&x["detail_text"]),
            )
            .filter(|_| !id.is_empty())
        })
        .take(KEEP)
        .collect()
}

/// 华尔街见闻快讯; a line without a title goes by its first 60 characters.
pub fn parse_wscn(v: &Value) -> Vec<Headline> {
    items(&v["data"]["items"])
        .iter()
        .filter_map(|x| {
            let mut title = s(&x["title"]);
            if title.is_empty() {
                title = s(&x["content_text"]).chars().take(60).collect();
            }
            line("wscn", title, s(&x["uri"]), s(&x["score"]))
        })
        .take(KEEP)
        .collect()
}

async fn fetch(
    client: &reqwest::Client,
    name: &str,
    url: &str,
    parse: fn(&Value) -> Vec<Headline>,
) -> Result<Vec<Headline>, String> {
    let r = client
        .get(url)
        .header("user-agent", UA)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("{name}：{e}"))?;
    if !r.status().is_success() {
        return Err(format!("{name}：HTTP {}", r.status()));
    }
    let v: Value = r.json().await.map_err(|e| format!("{name}：{e}"))?;
    let list = parse(&v);
    if list.is_empty() {
        return Err(format!("{name}：读不出内容"));
    }
    Ok(list)
}

/// Every list at once, each its own result.
pub async fn fetch_all(client: &reqwest::Client) -> Vec<Result<Vec<Headline>, String>> {
    let (a, b, c, d) = tokio::join!(
        fetch(client, "今日头条", TOUTIAO, parse_toutiao),
        fetch(client, "百度热搜", BAIDU, parse_baidu),
        fetch(client, "知乎热榜", ZHIHU, parse_zhihu),
        fetch(client, "华尔街见闻", WSCN, parse_wscn),
    );
    vec![a, b, c, d]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn fixture(name: &str) -> Value {
        let text = match name {
            "toutiao" => include_str!("fixtures/toutiao.json"),
            "baidu" => include_str!("fixtures/baidu.json"),
            "zhihu" => include_str!("fixtures/zhihu.json"),
            _ => include_str!("fixtures/wscn.json"),
        };
        serde_json::from_str(text).unwrap()
    }

    fn check(list: &[Headline], source: &str, first: &str) {
        assert!(!list.is_empty(), "{source}");
        assert_eq!(list[0].source, source);
        assert_eq!(list[0].title, first);
        assert!(
            list.iter().all(|h| h.url.starts_with("https://")),
            "{list:?}"
        );
    }

    #[test]
    fn toutiao_reads() {
        check(
            &parse_toutiao(&fixture("toutiao")),
            "toutiao",
            "华人厨师遭围殴致死为何引发全美震动",
        );
    }

    #[test]
    fn baidu_reads_and_leaves_out_the_pinned_line() {
        let list = parse_baidu(&fixture("baidu"));
        check(&list, "baidu", "官方证实：梁杰财是中国公民");
        assert_eq!(list.len(), 4);
        assert_eq!(list[3].title, "特朗普回应华人厨师被殴身亡");
    }

    #[test]
    fn zhihu_reads() {
        let list = parse_zhihu(&fixture("zhihu"));
        check(
            &list,
            "zhihu",
            "「天使女孩」蓝妮妮账号停更数月，家人称孩子大了不愿被拍，但没收入焦虑孩子未来，这种困境有啥办法解决吗？",
        );
        assert_eq!(
            list[0].url,
            "https://www.zhihu.com/question/2112164665505731398"
        );
        assert_eq!(list[0].heat, "385 万热度");
    }

    #[test]
    fn wallstreetcn_reads() {
        check(
            &parse_wscn(&fixture("wscn")),
            "wscn",
            "Anthropic首席执行官称将亲自积极推动AI安全防护措施",
        );
    }

    #[test]
    fn a_wallstreetcn_line_without_a_title_uses_its_text() {
        let v = json!({"data": {"items": [{"title": "", "content_text": "一二三四五六七八九十".repeat(10), "uri": "https://wallstreetcn.com/livenews/1", "score": 2}]}});
        let list = parse_wscn(&v);
        assert_eq!(list[0].title.chars().count(), 60);
        assert_eq!(list[0].heat, "2");
    }

    /// The real lists: `cargo test hot::feeds::tests::live -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn live() {
        for r in fetch_all(&reqwest::Client::new()).await {
            match r {
                Ok(list) => println!(
                    "{} {} 条，第一条：{}",
                    list[0].source,
                    list.len(),
                    list[0].title
                ),
                Err(e) => println!("失败 {e}"),
            }
        }
    }

    #[test]
    fn anything_else_reads_as_nothing() {
        let v = json!({});
        assert!(parse_toutiao(&v).is_empty());
        assert!(parse_baidu(&v).is_empty());
        assert!(parse_zhihu(&v).is_empty());
        assert!(parse_wscn(&v).is_empty());
    }
}
