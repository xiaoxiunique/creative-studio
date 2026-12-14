import type { Account, PlatformId } from "@shared/types";
import { ports, type PageHandle } from "../../ports";
import { cookieValue, platformCookieHeader } from "../browser/partition";
import { PlatformError, str, type PlatformProfile, type PostPage } from "./common";
import * as channels from "./channels/adapter";
import * as channelsPublish from "./channels/publish";
import * as douyin from "./douyin/adapter";
import * as xhs from "./xhs/adapter";
import * as xianyu from "./xianyu/client";
import * as weibo from "./weibo/client";
import * as toutiao from "./toutiao/client";
import * as wechatMp from "./wechat_mp/client";
import * as threads from "./threads/client";
import * as kuaishou from "./kuaishou/client";
import * as xiaomifeng from "./xiaomifeng/client";
import * as zuiyou from "./zuiyou/client";
import * as bilibili from "./bilibili/client";
import * as youtube from "./youtube/client";

/// 各平台统一入口。可选能力缺了就是该平台不支持。
export interface Adapter {
  fetchProfile(account: Account): Promise<PlatformProfile | null>;
  fetchPosts?(account: Account, cursor: string | null): Promise<PostPage>;
  fetchMetricHistory?(account: Account): Promise<Record<string, Record<string, number>>>;
  setVisibility?(account: Account, id: string, isPrivate: boolean): Promise<void>;
  deletePost?(account: Account, id: string): Promise<void>;
}

export const ADAPTERS: Record<PlatformId, Adapter> = {
  xiaohongshu: {
    fetchProfile: xhs.fetchProfile, fetchPosts: xhs.fetchPosts, setVisibility: xhs.setVisibility, deletePost: xhs.deletePost,
  },
  douyin: {
    fetchProfile: douyin.fetchProfile, fetchPosts: douyin.fetchPosts, fetchMetricHistory: douyin.fetchMetricHistory,
    setVisibility: douyin.setVisibility, deletePost: douyin.deletePost,
  },
  xianyu: {
    fetchProfile: xianyu.fetchProfile, fetchPosts: xianyu.fetchPosts,
    // 闲鱼只能下架（没有重新上架接口），不能删除
    setVisibility: (account, id, isPrivate) => {
      if (!isPrivate) throw new PlatformError("unsupported", "闲鱼不支持用接口重新上架");
      return xianyu.delist(account, id);
    },
  },
  channels: { fetchProfile: channels.overview, fetchPosts: channelsPublish.fetchPosts },
  xiaomifeng: { fetchProfile: xiaomifeng.fetchProfile, fetchPosts: xiaomifeng.fetchPosts },
  zuiyou: {
    fetchProfile: zuiyou.fetchProfile, fetchPosts: zuiyou.fetchPosts,
    setVisibility: zuiyou.setVisibility, deletePost: zuiyou.deletePost,
  },
  threads: { fetchProfile: threads.fetchProfile, fetchPosts: threads.fetchPosts, deletePost: threads.destroy },
  weibo: { fetchProfile: weibo.fetchProfile, fetchPosts: weibo.fetchPosts, deletePost: weibo.destroy },
  toutiao: { fetchProfile: toutiao.fetchProfile, fetchPosts: toutiao.fetchPosts },
  kuaishou: { fetchProfile: kuaishou.fetchProfile, fetchPosts: kuaishou.fetchPosts },
  bilibili: { fetchProfile: bilibili.fetchProfile, fetchPosts: bilibili.fetchPosts },
  youtube: { fetchProfile: youtube.fetchProfile, fetchPosts: youtube.fetchPosts },
  wechat_mp: { fetchProfile: wechatMp.fetchProfile, fetchPosts: wechatMp.fetchPosts },
};

/** 登录窗口 / 导入 Cookie：认出页面里（或分区里）当前登录的是谁；还没登录返回 null */
export async function identify(platform: PlatformId, page: PageHandle | null, partition: string): Promise<PlatformProfile | null> {
  switch (platform) {
    case "xiaohongshu": {
      if (!page) return null;
      const json = await ports().page.evaluate<Record<string, any> | null>(page, xhs.CURRENT_USER_SCRIPT).catch(() => null);
      const uid = str(json?.uid);
      if (!json || !uid || uid === "0") return null;
      return { uid, nickname: str(json.nickname) ?? "未命名账号", avatarUrl: str(json.avatar), handle: str(json.handle), metrics: {}, extra: {} };
    }
    case "douyin": {
      if (!page) return null;
      const user = await ports().page.evaluate<Record<string, any> | null>(page, douyin.CURRENT_USER_SCRIPT).catch(() => null);
      return user ? douyin.profileFrom(user) : null;
    }
    case "xianyu": {
      const cookie = await platformCookieHeader(partition, "xianyu");
      const unb = cookieValue(cookie, "unb");
      if (!unb) return null;
      return xianyu.profileWithCookie(partition, cookie, unb).catch(() => null);
    }
    case "channels": {
      if (!page) return null;
      const state = await channels.inspect(page, partition);
      return state.kind === "signedIn" ? state.profile : null;
    }
    case "weibo": return weibo.identify(partition);
    case "toutiao": return page ? toutiao.identify(page) : null;
    case "wechat_mp": return page ? wechatMp.identify(page) : null;
    case "threads": return threads.identify(partition);
    case "kuaishou": return kuaishou.identify(partition);
    case "bilibili": return bilibili.identify(partition);
    case "youtube": return youtube.identify(partition);
    case "xiaomifeng":
    case "zuiyou": return null;
  }
}
