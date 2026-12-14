import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Account } from "@shared/types";
import { cookies, cookieValue, platformCookieHeader } from "../../browser/partition";
import { PlatformError, asArray, asRecord, https, count, str, type PlatformPost, type PlatformProfile, type PostPage } from "../common";

/// Threads（threads.com）纯协议：Cookie 来自账号分区；首页 HTML 里取 fb_dtsg / lsd，
/// 之后用持久化 GraphQL doc_id 读资料 / 帖子，用 configure_text_only_post 发纯文字，
/// 图片 / 视频先 rupload 再 configure。写操作走 /api/graphql 时带 jazoest。

const BASE = "https://www.threads.com";
const IG_APP_ID = "238260118697367";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

const DOC_PROFILE = "39196493613330889";
const DOC_SEARCH = "40022497024004216";
const DOC_DELETE = "27448743884728086";

const FEED_PROVIDERS = [
  "BarcelonaIsLoggedIn", "BarcelonaShouldFetchPostAuthorFullName", "BarcelonaHasDearAlgoConsumption",
  "BarcelonaHasMetaAiContentAttachments", "BarcelonaMessagesHasLiveChatMessaging", "BarcelonaHasEventBadge",
  "BarcelonaHasBestOfThreads", "BarcelonaMessagingHasMetaAIBot", "BarcelonaGenAIRepliesEnabled",
  "BarcelonaIsSearchDiscoveryEnabled", "BarcelonaHasCommunities", "BarcelonaHasGameScoreShare",
  "BarcelonaHasPublicViewCountCard", "BarcelonaHasCommunityEmojiUpdateCard", "BarcelonaHasCommunityEntityCard",
  "BarcelonaHasScorecardCommunity", "BarcelonaHasSportTeamAllegianceCard", "BarcelonaHasNewspaperLinkStyle",
  "BarcelonaHasMessaging", "BarcelonaOptionalCookiesEnabled", "BarcelonaShouldFulfillLightboxQuery",
  "BarcelonaCanSeeSponsoredContent", "BarcelonaHasWebFavicons", "BarcelonaIsCrawler",
  "BarcelonaHasDearAlgoWebProduction", "BarcelonaHasCommunityTopContributors", "BarcelonaHasUnseenReplies",
  "BarcelonaHasCustomLikesConsumption", "BarcelonaHasViewerReplied", "BarcelonaHasPrivateRepliesDeprecation",
  "BarcelonaHasGhostPostEmojiActivation", "BarcelonaHasGhostPostProduction",
  "BarcelonaHasPodcastTranscriptConsumption", "BarcelonaHasPodcastV2Consumption",
  "BarcelonaHasNewsletterLinkPreview", "BarcelonaHasPublicViewCountShareCard",
  "BarcelonaShouldShowFediverseM075Features", "BarcelonaIsInternalUser",
];

const SEARCH_PROVIDERS = [
  ...FEED_PROVIDERS,
  "BarcelonaHasSERPHeader", "BarcelonaHasCommunitiesOrLoggedOut", "BarcelonaHasWebFavicons",
  "BarcelonaHasCommunityGreenDot", "BarcelonaMessagesHasLiveChatMessaging",
  "BarcelonaHasCommunityTopContributors", "BarcelonaHasCommunityBobbleheads",
  "BarcelonaHasCommunityTrendingBadging", "BarcelonaHasDearAlgoWebProduction",
  "BarcelonaHasPublicViewCountShareCard", "BarcelonaShouldShowFediverseM075Features",
];

const PROVIDER_VALUES: Record<string, unknown> = {
  BarcelonaIsLoggedIn: true, BarcelonaHasProfileSelfReplyContext: true, BarcelonaHasDearAlgoConsumption: true,
  BarcelonaHasDearAlgoWebProduction: false, BarcelonaHasEventBadge: false, BarcelonaGenAIRepliesEnabled: false,
  BarcelonaIsSearchDiscoveryEnabled: false, BarcelonaHasCommunities: true, BarcelonaHasGameScoreShare: true,
  BarcelonaHasPublicViewCountCard: true, BarcelonaHasPublicViewCountShareCard: false,
  BarcelonaHasCommunityEntityCard: true, BarcelonaHasCommunityEmojiUpdateCard: true,
  BarcelonaHasScorecardCommunity: true, BarcelonaHasSportTeamAllegianceCard: true,
  BarcelonaHasNewspaperLinkStyle: false, BarcelonaHasMessaging: true, BarcelonaMessagingHasMetaAIBot: false,
  BarcelonaMessagesHasLiveChatMessaging: false, BarcelonaHasViewerReplied: true,
  BarcelonaHasGhostPostEmojiActivation: false, BarcelonaHasGhostPostProduction: false,
  BarcelonaOptionalCookiesEnabled: true, BarcelonaShouldFulfillLightboxQuery: true,
  BarcelonaHasWebFavicons: false, BarcelonaIsCrawler: false, BarcelonaHasCommunityTopContributors: false,
  BarcelonaCanSeeSponsoredContent: false, BarcelonaShouldShowFediverseM075Features: true,
  BarcelonaShouldShowFediverseM1Features: true, BarcelonaIsInternalUser: false,
  BarcelonaHasMetaAiContentAttachments: false, BarcelonaShouldFetchPostAuthorFullName: false,
  BarcelonaHasBestOfThreads: true, BarcelonaHasUnseenReplies: false,
  BarcelonaHasCustomLikesConsumption: false, BarcelonaHasPrivateRepliesDeprecation: true,
  BarcelonaHasPodcastTranscriptConsumption: true, BarcelonaHasPodcastV2Consumption: true,
  BarcelonaHasPodcastV2Production: false, BarcelonaHasNewsletterLinkPreview: false,
  BarcelonaHasPermalinkIndentation: false, BarcelonaHasCommunityPermalinkPivots: false,
  BarcelonaHasInsightsPermalinkUFI: true, BarcelonaHasPostAuthorNotifControls: true,
  BarcelonaHasCommunityNoteWriteEntrypoint: false, BarcelonaHasSERPHeader: false,
  BarcelonaHasCommunitiesOrLoggedOut: true, BarcelonaHasCommunityGreenDot: false,
  BarcelonaHasCommunityBobbleheads: true, BarcelonaHasCommunityTrendingBadging: false,
  BarcelonaIsMicgThreadMigrationEnabled: true, BarcelonaIsMicgUserMigrationEnabled: true,
  BarcelonaIsMicgMessageMigrationEnabled: false, BarcelonaMessagesShouldIncludeNotificationSender: true,
  BarcelonaMessagesHasSnippetUnreadMessageCount: false, BarcelonaMessagesHasFastFollows: false,
  BarcelonaMessagesHasMRUnreadCountEnabled: false, BarcelonaSnapshotNumberOfMessages: 3,
};

const providers = (names: string[]) => Object.fromEntries(names.map((name) => [`__relay_internal__pv__${name}relayprovider`, PROVIDER_VALUES[name]]));

interface Tokens {
  cookie: string;
  csrf: string;
  jazoest: string;
  fbDtsg: string;
  lsd: string;
  actorId: string;
}

/** Threads 的登录 Cookie 有时同时写在 threads.com 与 instagram.com；threads.com 优先 */
async function cookieOf(partition: string): Promise<string> {
  const primary = await platformCookieHeader(partition, "threads");
  if (cookieValue(primary, "sessionid") && cookieValue(primary, "ds_user_id")) return primary;
  const merged = new Map<string, string>();
  for (const cookie of await cookies(partition, "instagram.com")) merged.set(cookie.name, cookie.value);
  for (const part of primary.split(";")) {
    const index = part.indexOf("=");
    if (index > 0) merged.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return [...merged.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

function baseHeaders(token: Tokens): Record<string, string> {
  return {
    authority: "www.threads.com", accept: "*/*", "accept-language": "en-US,en;q=0.9",
    origin: BASE, referer: BASE + "/", "user-agent": UA,
    "sec-ch-ua": '"Google Chrome";v="147", "Not.A/Brand";v="8", "Chromium";v="147"',
    "sec-ch-ua-mobile": "?0", "sec-ch-ua-platform": '"macOS"',
    "sec-fetch-dest": "empty", "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin",
    "x-asbd-id": "359341", "x-csrftoken": token.csrf, "x-fb-lsd": token.lsd, "x-ig-app-id": IG_APP_ID,
    cookie: token.cookie,
  };
}

export function jazoest(csrf: string): string {
  return "2" + [...csrf].reduce((sum, char) => sum + char.charCodeAt(0), 0);
}

export function tokensFromHtml(html: string, cookie: string): Tokens | null {
  const csrf = cookieValue(cookie, "csrftoken");
  if (!csrf) return null;
  const dtsg = html.match(/"DTSGInitData"\s*,\s*\[\]\s*,\s*\{[^}]*"token"\s*:\s*"([^"]+)"/)?.[1]
    ?? html.match(/\{"token":"(NAf[^"]+)"/)?.[1];
  const lsd = html.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1];
  const actorId = html.match(/"actorID"\s*:\s*"(\d+)"/)?.[1] ?? cookieValue(cookie, "ds_user_id") ?? "0";
  if (!dtsg || !lsd) return null;
  return { cookie, csrf, jazoest: jazoest(csrf), fbDtsg: dtsg, lsd, actorId };
}

async function loadTokens(partition: string): Promise<Tokens> {
  const cookie = await cookieOf(partition);
  if (!cookieValue(cookie, "sessionid") || !cookieValue(cookie, "ds_user_id")) throw PlatformError.loginRequired();
  let response: Response;
  try {
    response = await fetch(BASE + "/", { headers: { "user-agent": UA, accept: "text/html", cookie } , signal: AbortSignal.timeout(30_000) });
  } catch {
    throw PlatformError.network();
  }
  if (response.status === 401 || response.status === 403) throw PlatformError.loginRequired();
  const html = await response.text();
  const tokens = tokensFromHtml(html, cookie);
  if (!tokens) {
    if (/accounts\/login|login\/|登入|Log in/i.test(html)) throw PlatformError.loginRequired();
    throw PlatformError.failed("Threads 首页里没有取到 fb_dtsg / lsd，登录态可能已失效");
  }
  return tokens;
}

async function gql(token: Tokens, friendly: string, docId: string, variables: Record<string, unknown>, endpoint = "/graphql/query"): Promise<Record<string, any>> {
  const params = new URLSearchParams({
    av: token.actorId, __user: "0", __a: "1", __comet_req: "29",
    fb_dtsg: token.fbDtsg, lsd: token.lsd, fb_api_caller_class: "RelayModern", server_timestamps: "true",
    fb_api_req_friendly_name: friendly, variables: JSON.stringify(variables), doc_id: docId,
  });
  if (endpoint === "/api/graphql") params.set("jazoest", token.jazoest);
  const response = await fetch(BASE + endpoint, {
    method: "POST", body: params,
    headers: { ...baseHeaders(token), "x-fb-friendly-name": friendly, "content-type": "application/x-www-form-urlencoded" },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 401 || response.status === 403) throw PlatformError.loginRequired();
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw PlatformError.failed(`Threads 接口返回非 JSON（HTTP ${response.status}）`);
  }
}

// MARK: - 解析

export function profileMetrics(user: Record<string, any>): Record<string, number> {
  return {
    followers: count(user.follower_count) ?? 0,
    following: count(user.following_count) ?? 0,
    posts: count(user.media_count) ?? 0,
    likes_received: count(user.total_like_count) ?? 0,
  };
}

export function profileFromUser(user: Record<string, any>, uid: string): PlatformProfile {
  const username = str(user.username);
  const nickname = str(user.full_name) ?? username ?? `Threads ${uid}`;
  return {
    uid: str(user.pk ?? user.id ?? uid) ?? uid,
    nickname,
    avatarUrl: https(str(user.profile_pic_url)),
    handle: username,
    metrics: profileMetrics(user),
    extra: {},
  };
}

export function postFrom(post: Record<string, any>): PlatformPost {
  const caption = asRecord(post.caption);
  const fragments = asArray(asRecord(post.text_fragments).fragments);
  const text = str(caption.text) ?? (fragments.map((f) => str(asRecord(f).plaintext) ?? "").join("") || null);
  const tpa = asRecord(post.text_post_app_info);
  const user = asRecord(post.user);
  const username = str(user.username);
  const code = str(post.code);
  const images = asArray(post.image_versions2?.candidates);
  const videos = asArray(post.video_versions);
  return {
    id: str(post.pk ?? post.id) ?? "",
    type: videos.length ? "video" : images.length ? "image" : "note",
    title: null,
    text,
    coverUrl: https(str(asRecord(images[0]).url) ?? str(asRecord(videos[0]).url)),
    url: code && username ? `https://www.threads.com/@${username}/post/${code}` : null,
    visibility: null,
    publishedAt: post.taken_at ? Number(post.taken_at) * 1000 : null,
    metrics: {
      likes: count(post.like_count) ?? 0,
      comments: count(tpa.direct_reply_count) ?? 0,
      shares: count(tpa.repost_count) ?? 0,
      quotes: count(tpa.quote_count) ?? 0,
    },
    extra: code ? { code } : {},
  };
}

function collectPosts(data: Record<string, any>): { posts: PlatformPost[]; nextCursor: string | null } {
  const media = asRecord(data.mediaData);
  const posts: PlatformPost[] = [];
  for (const edge of asArray(media.edges)) {
    for (const item of asArray(asRecord(asRecord(edge).node).thread_items)) {
      const post = asRecord(asRecord(item).post);
      if (post.pk) posts.push(postFrom(post));
    }
  }
  const page = asRecord(media.page_info);
  return { posts, nextCursor: page.has_next_page ? str(page.end_cursor) : null };
}

/** 搜索结果的字段层级不稳定，递归找所有像帖子的对象 */
function deepPosts(value: unknown, out: PlatformPost[] = [], seen = new Set<string>()): PlatformPost[] {
  if (Array.isArray(value)) {
    for (const item of value) deepPosts(item, out, seen);
    return out;
  }
  const record = asRecord(value);
  if (!Object.keys(record).length) return out;
  const pk = str(record.pk ?? record.id);
  if (pk && (record.caption !== undefined || record.text_post_app_info !== undefined || record.taken_at !== undefined) && !seen.has(pk)) {
    seen.add(pk);
    const post = postFrom(record);
    if (post.id) out.push(post);
  }
  for (const child of Object.values(record)) deepPosts(child, out, seen);
  return out;
}

function userFromData(data: Record<string, any>): Record<string, any> | null {
  const direct = asRecord(data.user);
  if (direct.pk || direct.username) return direct;
  for (const edge of asArray(asRecord(data.mediaData).edges)) {
    for (const item of asArray(asRecord(asRecord(edge).node).thread_items)) {
      const user = asRecord(asRecord(asRecord(item).post).user);
      if (user.pk || user.username) return user;
    }
  }
  return null;
}

// MARK: - 适配器

export async function identify(partition: string): Promise<PlatformProfile | null> {
  const cookie = await cookieOf(partition);
  const uid = cookieValue(cookie, "ds_user_id");
  if (!uid || !cookieValue(cookie, "sessionid")) return null;
  const token = await loadTokens(partition);
  const data = await profilePage(token, uid, null);
  const user = userFromData(data);
  return user ? profileFromUser(user, uid) : { uid, nickname: `Threads ${uid}`, avatarUrl: null, handle: null, metrics: {}, extra: {} };
}

function profilePage(token: Tokens, uid: string, after: string | null): Promise<Record<string, any>> {
  return gql(token, "BarcelonaProfileThreadsTabRefetchableDirectQuery", DOC_PROFILE, {
    after, allow_page_info_for_lox_user: false, before: null, first: 10, last: null, userID: uid,
    ...providers(FEED_PROVIDERS),
  });
}

export async function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  return identify(account.partition);
}

export async function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  const token = await loadTokens(account.partition);
  const page = await profilePage(token, account.uid, cursor);
  return collectPosts(asRecord(page.data));
}

export async function search(account: Account, query: string): Promise<{ posts: PlatformPost[]; raw: Record<string, any> }> {
  const token = await loadTokens(account.partition);
  const payload = await gql(token, "BarcelonaSearchResultsRefetchableQuery", DOC_SEARCH, {
    after: null, before: null, first: 20, has_communities: true, has_community_green_dot: false,
    has_favicons: false, has_live_chats: false, has_serp_header: false, last: null, meta_place_id: null,
    pinned_ids: null, power_search_info: null, query, recent: 0, search_surface: null, tagID: null,
    trend_fbid: null, ...providers(SEARCH_PROVIDERS),
  });
  return { posts: deepPosts(payload), raw: payload };
}

// MARK: - 发布

export interface ThreadsDraft {
  caption: string;
  media: string[];
  mediaType: "image" | "video";
  replyControl: "everyone" | "accounts_you_follow" | "mentioned_only";
  topic: string | null;
}

function snippet(text: string) {
  const lines = text.split("\n");
  let offset = 0;
  return {
    link_attachment_url: null,
    plaintext: text,
    text_with_styling_info: lines.map((line, index) => {
      const display = line + (index < lines.length - 1 ? "\n" : "");
      const item = {
        display_text: display, offset,
        styling_info: { is_bold: false, is_highlight: false, is_italic: false, is_strikethrough: false, is_underline: false },
      };
      offset += display.length;
      return item;
    }),
  };
}

function replyControlInfo(replyControl: ThreadsDraft["replyControl"]): number {
  return { everyone: 0, accounts_you_follow: 1, mentioned_only: 2 }[replyControl] ?? 0;
}

function textPostInfo(draft: ThreadsDraft): string {
  const info: Record<string, any> = {
    community_flair_id: null, entry_point: "top_of_profile", excluded_inline_media_ids: "[]",
    fediverse_composer_enabled: true, is_genai_invocation_post: false, is_reply_approval_enabled: false,
    is_spoiler_media: false, link_attachment_url: null, link_preview_default_render_style: null,
    reply_control: replyControlInfo(draft.replyControl), self_thread_context_id: randomUUID(),
    snippet_attachment: null, special_effects_enabled_str: null, tag_header: draft.topic ? { display_text: draft.topic } : null,
    text_with_entities: { entities: [], text: draft.caption },
  };
  return JSON.stringify(info);
}

async function uploadMedia(token: Tokens, file: string, mediaType: number, isSidecar: boolean): Promise<string> {
  const data = readFileSync(file);
  const uploadId = String(Date.now());
  const entity = `fb_uploader_${uploadId}`;
  const params: Record<string, any> = { is_sidecar: isSidecar ? "1" : "0", is_threads: "1", media_type: mediaType, upload_id: uploadId };
  if (mediaType === 2) params.extract_cover_frame = "1";
  const folder = mediaType === 1 ? "rupload_igphoto" : "rupload_igvideo";
  const response = await fetch(`${BASE}/${folder}/${entity}`, {
    method: "POST", body: data,
    headers: {
      ...baseHeaders(token), "x-csrftoken": token.csrf, "x-ig-app-id": IG_APP_ID, offset: "0",
      "x-entity-length": String(data.length), "x-entity-name": entity,
      "x-entity-type": mediaType === 1 ? "image/jpeg" : "video/mp4",
      "x-instagram-rupload-params": JSON.stringify(params),
    },
    signal: AbortSignal.timeout(300_000),
  });
  if (response.status === 401 || response.status === 403) throw PlatformError.loginRequired();
  const body = await response.json().catch(() => ({} as Record<string, any>));
  if (body.status !== "ok") throw PlatformError.failed(`Threads 媒体上传失败：${JSON.stringify(body).slice(0, 200)}`);
  return String(body.upload_id ?? uploadId);
}

export async function publish(account: Account, draft: ThreadsDraft): Promise<{ pk: string | null; code: string | null; url: string | null }> {
  const token = await loadTokens(account.partition);
  let response: Record<string, any>;
  if (draft.media.length > 0) {
    const mediaType = draft.mediaType === "video" ? 2 : 1;
    const uploads = [];
    for (const file of draft.media) uploads.push(await uploadMedia(token, file, mediaType, draft.media.length > 1));
    const info = JSON.parse(textPostInfo(draft));
    if (draft.media.length > 1) {
      info.carousel_experience = "legacy";
      info.carousel_item_count = uploads.length;
      info.fallback_or_rejection_category = "none";
    }
    const session = [0, 1, 2].map(() => randomUUID().replaceAll("-", "").slice(0, 6)).join(":");
    if (draft.media.length > 1) {
      const body = {
        audience: "default", caption: draft.caption,
        children_metadata: uploads.map((uploadId) => ({ upload_id: uploadId })),
        client_sidecar_id: String(Date.now()),
        creator_geo_gating_info: JSON.stringify({ whitelist_country_codes: [] }),
        internal_features: "", is_threads: true, is_upload_type_override_allowed: "1",
        nav_chain: "BarcelonaComposerPostIntentDialogRoot:ig_text_feed_timeline:1:via_cold_start,BarcelonaHomeRoot:ig_text_feed_timeline:2:unexpected",
        should_include_permalink: true, text_post_app_info: JSON.stringify(info), web_session_id: session,
      };
      response = await postForm(token, "/api/v1/media/configure_text_post_app_sidecar/", JSON.stringify(body), "text/plain;charset=UTF-8");
    } else {
      const data: Record<string, string> = {
        async_publish: "", audience: "default", barcelona_source_reply_id: "", caption: draft.caption,
        chain_id: "", chain_index: "", chain_length: "",
        creator_geo_gating_info: JSON.stringify({ whitelist_country_codes: [] }),
        cross_share_info: "", custom_accessibility_caption: "", gen_ai_detection_method: "", internal_features: "",
        is_meta_only_post: "", is_paid_partnership: "", is_threads: "true", is_upload_type_override_allowed: "1",
        music_params: "", nav_chain: "BarcelonaComposerPostIntentDialogRoot:ig_text_feed_timeline:1:via_cold_start,BarcelonaHomeRoot:ig_text_feed_timeline:2:unexpected",
        should_include_permalink: "true", text_post_app_info: JSON.stringify(info), upload_id: uploads[0],
        usertags: "", web_session_id: session, jazoest: token.jazoest,
      };
      response = await postForm(token, "/api/v1/media/configure_text_post_app_feed/", data);
    }
  } else {
    const data: Record<string, string> = {
      async_publish: "", audience: "default", barcelona_source_reply_id: "", caption: draft.caption,
      chain_id: "", chain_index: "", chain_length: "",
      creator_geo_gating_info: JSON.stringify({ whitelist_country_codes: [] }),
      cross_share_info: "", custom_accessibility_caption: "", gen_ai_detection_method: "", internal_features: "",
      is_meta_only_post: "", is_paid_partnership: "", is_upload_type_override_allowed: "1", music_params: "",
      publish_mode: "text_post", should_include_permalink: "true", upload_id: String(Date.now()),
      web_session_id: [0, 1, 2].map(() => randomUUID().replaceAll("-", "").slice(0, 6)).join(":"), jazoest: token.jazoest,
      text_post_app_info: textPostInfo(draft),
    };
    response = await postForm(token, "/api/v1/media/configure_text_only_post/", data);
  }
  if (response.status !== "ok") throw PlatformError.failed(`Threads 发布失败：${JSON.stringify(response).slice(0, 300)}`);
  const media = asRecord(response.media);
  const pk = str(media.pk);
  const code = str(media.code);
  const raw = str(media.permalink);
  const permalink = raw ? (raw.startsWith("/") ? `${BASE}${raw}` : https(raw)) : null;
  return { pk, code, url: permalink ?? (code && account.handle ? `https://www.threads.com/@${account.handle}/post/${code}` : null) };
}

async function postForm(token: Tokens, path: string, body: Record<string, string> | string, contentType?: string): Promise<Record<string, any>> {
  const payload = typeof body === "string" ? body : new URLSearchParams(body).toString();
  const response = await fetch(BASE + path, {
    method: "POST", body: payload,
    headers: { ...baseHeaders(token), "x-instagram-ajax": "0", "content-type": contentType ?? "application/x-www-form-urlencoded" },
    signal: AbortSignal.timeout(120_000),
  });
  if (response.status === 401 || response.status === 403) throw PlatformError.loginRequired();
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw PlatformError.failed(`Threads 发布接口返回非 JSON（HTTP ${response.status}）`);
  }
}

export async function destroy(account: Account, pk: string): Promise<void> {
  const token = await loadTokens(account.partition);
  const payload = await gql(token, "useTHDeletePostMutation", DOC_DELETE, { mediaID: pk }, "/api/graphql");
  const deleted = asRecord(asRecord(payload.data).data).did_delete;
  if (!deleted) throw PlatformError.failed(`Threads 删除失败：${JSON.stringify(payload).slice(0, 300)}`);
}

export { snippet };
