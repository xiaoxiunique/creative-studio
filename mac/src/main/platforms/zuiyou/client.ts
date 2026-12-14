import { createCipheriv, createDecipheriv, createHash, constants, publicEncrypt, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { gunzipSync, deflateSync } from "node:zlib";
import type { Account } from "@shared/types";
import { loadCredential, saveCredential } from "../credentials";
import { PlatformError, asArray, asRecord, count, str, type PlatformPost, type PlatformProfile, type PostPage } from "../common";

/// 最右（cn.xiaochuankeji.tieba）纯协议：没有网页登录，凭据从 Android 端 / 现有 SDK 导入。
/// 请求体 AES-128-CBC（IV 必须新鲜），URL 带 sign=v2-<自定义初始值 MD5>；会话 duck 由响应头换发。

const API_HOST = "api.izuiyou.com";
const API = `https://${API_HOST}`;
const APP_VERSION = "7.3.12";
const RSA_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAttNYYI22R9cqurWyWcJ6
h1R/fo/K17ekzuz5cHpR85qsMhVW7xIAcpuDzufTbE3/4cJO+r6XwZ8o3/e8mik2
PqUqG2GlpyHSfC1v1bcqvvjCKi5Gux5qvbPbP9kzSgOODh8Z+22Ai/NBTk8CWZIv
YWuFm0nHy5Hlhh3KzpWPKCWySsYpqXe0R2p0Q3ybFsl9EksZSnTzUcnjJXJe0PaQ
F1b77h8mzZKtRdW+U5h53Rfm7NwT07g3FFN6txuKeUE51TjhesQ9uA/wfXUJRY6s
c60XJZ/bGQMBpIv/qNydEpib7u5ONJ/UAlvTkuXaewSs1Pq9c/udWQzwdoff5D9X
eQIDAQAB
-----END PUBLIC KEY-----`;

export interface ZuiyouAccount {
  api: string;
  app_version: string;
  mid: number;
  token: string;
  passwd: string;
  uuid: string;
  hemera: string;
  key: string;
  duck: string;
  sample: Record<string, any>;
}

export function normalizeAccount(input: unknown): ZuiyouAccount {
  const raw = asRecord(input);
  const nested = asRecord(raw.account);
  const data = Object.keys(nested).length ? nested : raw;
  const key = str(data.key);
  const sample = asRecord(data.sample);
  if (!key || key.length !== 32) throw new Error("凭据缺少 32 位十六进制 key，请用 androids/zuiyou/tools/zuiyou.py 导出 zuiyou_account.json");
  const account: ZuiyouAccount = {
    api: str(data.api) ?? API,
    app_version: str(data.app_version) ?? APP_VERSION,
    mid: Number(data.mid ?? sample.h_m ?? 0),
    token: str(data.token) ?? str(sample.token) ?? "",
    passwd: str(data.passwd) ?? "",
    uuid: str(data.uuid) ?? "",
    hemera: str(data.hemera) ?? "",
    key,
    duck: str(data.duck) ?? "",
    sample,
  };
  if (!account.mid) throw new Error("凭据缺少 mid（账号 id）");
  return account;
}

// MARK: - 自定义 MD5（初始化向量与标准 MD5 不同）

const MD5_IV = [0x67552301, 0xedcdab89, 0x98badefe, 0x16325476];
const K = [
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];
const SHIFT = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const u32 = (value: number) => value >>> 0;
const rotl = (value: number, bits: number) => u32((value << bits) | (value >>> (32 - bits)));

export function md5Custom(data: Buffer, iv = MD5_IV): string {
  const message = Buffer.from(data);
  const bitLength = BigInt(message.length) * 8n;
  const padded = Buffer.alloc(Math.ceil((message.length + 9) / 64) * 64);
  message.copy(padded);
  padded[message.length] = 0x80;
  padded.writeBigUInt64LE(bitLength, padded.length - 8);
  const h = [...iv];
  for (let offset = 0; offset < padded.length; offset += 64) {
    const m = Array.from({ length: 16 }, (_, index) => padded.readUInt32LE(offset + index * 4));
    let [a, b, c, d] = h;
    for (let j = 0; j < 64; j++) {
      let f: number;
      let g: number;
      if (j < 16) { f = (b & c) | (~b & d); g = j; }
      else if (j < 32) { f = (d & b) | (~d & c); g = (5 * j + 1) % 16; }
      else if (j < 48) { f = b ^ c ^ d; g = (3 * j + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * j) % 16; }
      f = u32(f + a + K[j] + m[g]);
      const next = u32(b + rotl(f, SHIFT[(j >> 4) * 4 + (j % 4)]));
      a = d; d = c; c = b; b = next;
    }
    h[0] = u32(h[0] + a); h[1] = u32(h[1] + b); h[2] = u32(h[2] + c); h[3] = u32(h[3] + d);
  }
  const out = Buffer.alloc(16);
  h.forEach((value, index) => out.writeUInt32LE(value, index * 4));
  return out.toString("hex");
}

class BionicRand {
  private state: number[];
  private f = 3;
  private r = 0;
  constructor(seed: number) {
    seed = (seed & 0x7fffffff) || 1;
    this.state = [seed];
    let w = seed;
    for (let index = 1; index < 31; index++) {
      const hi = Math.floor(w / 127773);
      const lo = w % 127773;
      w = 16807 * lo - 2836 * hi;
      if (w < 0) w += 2147483647;
      this.state.push(w);
    }
    for (let index = 0; index < 310; index++) this.rand();
  }
  rand(): number {
    const value = u32(this.state[this.f] + this.state[this.r]);
    this.state[this.f] = value;
    this.f = (this.f + 1) % 31;
    this.r = (this.r + 1) % 31;
    return value >>> 1;
  }
}

export function generateIv(plainLength: number): Buffer {
  const body: number[] = [];
  let last = 0;
  for (let index = 0; index < 15; index++) {
    let usec = Number((process.hrtime.bigint() / 1000n) % 1_000_000n);
    if (usec < last) usec = last;
    last = usec;
    body.push(new BionicRand(usec).rand() % 255);
  }
  return Buffer.from([body[0], (0x10 - (plainLength % 0x10)) & 0xff, ...body.slice(1)]);
}

// MARK: - 编解码

function encodeAes(key: Buffer, plain: Buffer, iv?: Buffer): Buffer {
  const pad = 0x10 - (plain.length % 0x10);
  const prefix = randomBytes(pad);
  const useIv = iv ?? generateIv(plain.length);
  const cipher = createCipheriv("aes-128-cbc", key, useIv);
  cipher.setAutoPadding(false);
  return Buffer.concat([useIv, cipher.update(Buffer.concat([prefix, plain])), cipher.final()]);
}

function decodeAes(key: Buffer, data: Buffer): Buffer {
  if (data.length < 32 || data.length % 16 !== 0) throw new Error("bad ciphertext");
  const iv = data.subarray(0, 16);
  const decipher = createDecipheriv("aes-128-cbc", key, iv);
  decipher.setAutoPadding(false);
  const out = Buffer.concat([decipher.update(data.subarray(16)), decipher.final()]);
  const pad = iv[1];
  return pad > 0 && pad <= 16 ? out.subarray(pad) : out;
}

function parseResponse(blob: Buffer): Record<string, any> {
  for (let cut = 0; cut <= 16; cut++) {
    const chunk = blob.subarray(cut);
    try {
      return JSON.parse(gunzipSync(chunk).toString("utf8"));
    } catch { /* try plain */ }
    try {
      return JSON.parse(chunk.toString("utf8"));
    } catch { /* next cut */ }
  }
  throw PlatformError.failed("最右响应既不是 gzip 也不是明文 JSON");
}

function duck(value: string | null | undefined): string {
  const text = String(value ?? "");
  return text.startsWith("1-") ? text.slice(2) : text;
}

function localProtocolKey(key: Buffer): string {
  const encrypted = publicEncrypt(
    { key: RSA_PUBLIC_KEY_PEM, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    key,
  );
  return "cat-" + encrypted.toString("base64");
}

interface RawResponse { status: number; headers: Record<string, string>; body: Buffer }

function httpPost(host: string, path: string, body: Buffer, headers: Record<string, string>): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const options: RequestOptions = {
      hostname: host, path, method: "POST", rejectUnauthorized: false,
      headers: { ...headers, Host: host, "Content-Type": "application/xcp", "Content-Length": String(body.length), Connection: "Keep-Alive", "Accept-Encoding": "gzip" },
      timeout: 30_000,
    };
    const request = httpsRequest(options, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => {
        const flat: Record<string, string> = {};
        for (const [key, value] of Object.entries(response.headers)) {
          if (value !== undefined) flat[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
        }
        resolve({ status: response.statusCode ?? 0, headers: flat, body: Buffer.concat(chunks) });
      });
    });
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
    request.end(body);
  });
}

// MARK: - 客户端

export class ZuiyouClient {
  account: ZuiyouAccount;
  private key: Buffer;
  private protocolKey: string;
  private dirty = false;

  constructor(account: ZuiyouAccount) {
    this.account = account;
    this.key = Buffer.from(account.key, "hex");
    this.protocolKey = duck(account.duck);
  }

  frame(): Record<string, any> {
    const sample = asRecord(this.account.sample);
    const frame: Record<string, any> = {};
    for (const [key, value] of Object.entries(sample)) {
      if (["token", "android_id", "h_ids", "h_os_type"].includes(key) || key.startsWith("h_")) frame[key] = value;
    }
    frame.h_m = this.account.mid;
    frame.token = this.account.token;
    frame.h_ts = Date.now();
    return frame;
  }

  async post(endpoint: string, body: Record<string, any>, protocol?: string | null): Promise<Record<string, any>> {
    const plain = Buffer.from(JSON.stringify(body), "utf8");
    const encrypted = encodeAes(this.key, plain);
    const url = `${this.account.api.replace(/\/$/, "")}${endpoint}`;
    const separator = url.includes("?") ? "&" : "?";
    const signed = `${url}${separator}sign=v2-${md5Custom(encrypted)}`;
    const path = signed.slice(url.indexOf("/", url.indexOf("//") + 2));
    const headers = {
      ZYP: `mid=${body.h_m ?? this.account.mid}`,
      "X-Xc-Agent": `av=${this.account.app_version},dt=${body.h_dt ?? 0}`,
      "User-Agent": `okhttp/3.12.2 Zuiyou/${this.account.app_version} (Android/33)`,
      "X-Xc-Proto-Req": protocol ?? this.protocolKey,
      "Request-Type": "text/json",
    };
    let response: RawResponse;
    try {
      response = await httpPost(API_HOST, path, encrypted, headers);
    } catch {
      throw PlatformError.network();
    }
    if (response.status === 401 || response.status === 403) throw PlatformError.loginRequired();
    const nextDuck = duck(response.headers["x-xc-proto-res"]);
    if (nextDuck) {
      this.account.duck = nextDuck;
      this.protocolKey = nextDuck;
      this.dirty = true;
    }
    let payload: Record<string, any>;
    try {
      payload = parseResponse(decodeAes(this.key, response.body));
    } catch {
      try {
        payload = parseResponse(response.body);
      } catch {
        throw PlatformError.loginRequired();
      }
    }
    return payload;
  }

  async call(endpoint: string, body: Record<string, any> = {}, protocol?: string | null): Promise<Record<string, any>> {
    const merged = { ...this.frame(), ...body };
    const payload = await this.post(endpoint, merged, protocol);
    const ret = Number(payload.ret ?? 0);
    if (ret === -11 || ret === -1 && /登录|授权/i.test(String(payload.msg ?? ""))) throw PlatformError.loginRequired();
    if (ret < 0 && ret !== -3333) throw PlatformError.failed(`最右接口失败（ret ${ret}）：${payload.msg ?? "未知错误"}`);
    return payload;
  }

  async renew(): Promise<void> {
    if (!this.account.passwd) throw PlatformError.loginRequired();
    const cat = localProtocolKey(this.key);
    await this.post("/account/report_hemera", { ...this.frame(), hemera: this.account.hemera }, cat).catch(() => {});
    const nonceResponse = await this.post("/account/nonce", { ...this.frame(), mid: this.account.mid, hemera: this.account.hemera });
    const nonce = str(asRecord(nonceResponse.data).nonce);
    if (!nonce) throw PlatformError.failed("最右续期没有拿到 nonce");
    const authKey = createHash("md5").update(this.account.passwd + nonce + this.account.mid).digest("hex");
    const auth = await this.post("/account/auth", {
      ...this.frame(), key: authKey, nonce, uuid: this.account.uuid, hemera: this.account.hemera,
    });
    const token = str(asRecord(auth.data).token);
    if (!token) throw PlatformError.loginRequired();
    this.account.token = token;
    this.account.sample.token = token;
    this.dirty = true;
  }

  async ensure(): Promise<void> {
    try {
      await this.call("/my/profile");
    } catch (error) {
      // 会话过期时服务端有时回 -11，有时只回 -1「请求参数错误」；只要还有 passwd 就续期一次再试
      if (!(error instanceof PlatformError) || (error.kind !== "loginRequired" && error.kind !== "failed")) throw error;
      if (!this.account.passwd) throw error;
      await this.renew();
      await this.call("/my/profile");
    }
  }

  // ---- 读 ----

  async profile(): Promise<Record<string, any>> {
    await this.ensure();
    return asRecord((await this.call("/my/profile")).data);
  }

  async posts(): Promise<Record<string, any>> {
    await this.ensure();
    return asRecord((await this.call("/my/posts")).data);
  }

  async feed(): Promise<Record<string, any>> {
    await this.ensure();
    return asRecord((await this.call("/index/recommend", {
      filter: "all", auto: 1, tab: "推荐", refresh_count: 2, direction: "down",
      c_types: [1, 2, 11, 15, 16, 17, 52, 53, 40, 50, 41, 70, 22, 25, 27, 88, 89],
      sdk_ver: { tt: "7.3.0.8", tx: "4.670.1540", mimo: "5.3.8" },
      ad_wakeup: 1, manufacturer: "Xiaomi", unread_pids: [],
      h_ua: "Mozilla/5.0 (Linux; Android 13; 22041216C Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/104.0.5112.97 Mobile Safari/537.36",
    })).data);
  }

  async search(keyword: string, offset = 0): Promise<Record<string, any>> {
    await this.ensure();
    return asRecord((await this.call("/search/post", {
      q: keyword, offset, c_types: [1, 70, 2], search_version: "v2", is_click_sug: 0,
    })).data);
  }

  async setPrivate(pid: number, privateValue: boolean): Promise<void> {
    await this.ensure();
    await this.call("/post/set_post_private", { pid, private: privateValue ? 1 : 0 });
    this.flush();
  }

  async deletePost(pid: number): Promise<void> {
    await this.ensure();
    await this.call("/post/delete", { pid, reason: 0 });
    this.flush();
  }

  // ---- 发布 ----

  async publishText(content: string, tid = 400465): Promise<Record<string, any>> {
    await this.ensure();
    return this.create(content, { tid });
  }

  async publishImage(file: string, content: string, tid = 400465): Promise<Record<string, any>> {
    await this.ensure();
    const rid = await this.uploadImage(file);
    return this.create(content, { tid, rid, media: "img", localPath: file });
  }

  async publishVideo(file: string, content: string, width: number, height: number, tid = 400465): Promise<Record<string, any>> {
    await this.ensure();
    const rid = await this.uploadVideo(file, width, height);
    return this.create(content, { tid, rid, media: "video", localPath: file, width, height });
  }

  private async create(content: string, options: { tid: number; rid?: number; media?: string; localPath?: string; width?: number; height?: number }): Promise<Record<string, any>> {
    const body: Record<string, any> = {
      tid: options.tid, content, from: "index", c_type: 1, localid: Date.now(), topic_from: 0,
      select_topics: [{ tid: options.tid, tab: "最近", select_location: 1, select_from: "model" }],
      is_topic_recommend: 1, is_adopt_recommend: 1, part_id: -1, cid: -1,
      trans_publish: "", cur_page: "publish_post", from_page: "my",
      aigc_author_statement: 0, video_votes: [],
    };
    if (options.rid) {
      body.imgs = [options.rid];
      body.local_info = [{
        id: options.rid, type: options.media, path: options.localPath ?? "",
        width: options.width ?? 0, height: options.height ?? 0,
      }];
      if (options.media === "video") body.videos = [{ id: options.rid, type: 0 }];
    }
    const result = await this.call("/post/create_v2", body);
    this.flush();
    return result;
  }

  private async ossConfig(): Promise<Record<string, any>> {
    return asRecord((await this.call("/upload/oss_config", { version: 1, type: "post" })).data);
  }

  private async ossPut(kind: "img" | "video", object: string, data: Buffer, contentType: string): Promise<void> {
    const config = await this.ossConfig();
    const bucket = kind === "img" ? config.imgbuck : config.videobuck;
    const host = String(config.endpoint).split("//").pop();
    const date = new Date().toUTCString();
    const cont = `PUT\n\n${contentType}\n${date}\nx-oss-object-acl:public-read\n/${bucket}/${object}`;
    const signature = str(asRecord((await this.call("/upload/custom_auth", { cont })).data).appsig);
    if (!signature) throw PlatformError.failed("最右 OSS 授权没有返回 appsig");
    const response = await fetch(`http://${bucket}.${host}/${object}`, {
      method: "PUT", body: new Uint8Array(data),
      headers: { Authorization: signature, Date: date, "Content-Type": contentType, "x-oss-object-acl": "public-read" },
      signal: AbortSignal.timeout(15 * 60_000),
    }).catch(() => { throw PlatformError.network(); });
    if (!response.ok) throw PlatformError.failed(`最右 ${kind} 上传失败（HTTP ${response.status}）`);
  }

  private objectKey(directory: string): string {
    const hex = () => randomBytes(1)[0].toString(16).padStart(2, "0");
    return `${directory}/${hex()}/${hex()}/${randomUUID()}`;
  }

  private async genId(resource: Record<string, any>): Promise<number> {
    const data = asRecord((await this.call("/upload/genid", { res: [resource], type: "post" })).data);
    const info = asRecord(data.resinfo);
    const entry = info[resource.uri] ? asRecord(info[resource.uri]) : asRecord(Object.values(info)[0]);
    const id = Number(entry.id);
    if (!Number.isFinite(id) || !id) throw PlatformError.failed("最右 genid 没有返回资源 id");
    return id;
  }

  private async uploadImage(file: string): Promise<number> {
    const config = await this.ossConfig();
    const data = readFileSync(file);
    const format = (file.split(".").pop() ?? "png").toLowerCase();
    const object = this.objectKey(String(config.imgdir));
    await this.ossPut("img", object, data, format === "png" ? "image/png" : "image/jpeg");
    return this.genId({
      cover_type: 0, fmt: format, h: 0, w: 0, md5b64: createHash("md5").update(data).digest("hex"),
      id: 0, resid: object, restype: "img", o: 0, uri: object, url: "", thumb_uri: "", wm_type: 0,
    });
  }

  private async uploadVideo(file: string, width: number, height: number): Promise<number> {
    const config = await this.ossConfig();
    const data = readFileSync(file);
    const videoObject = this.objectKey(String(config.videodir));
    const coverObject = this.objectKey(String(config.imgdir));
    await this.ossPut("video", videoObject, data, "video/mp4");
    await this.ossPut("img", coverObject, solidPng(720, 720), "image/png");
    return this.genId({
      cover_type: 0, fmt: "mp4", h: height, w: width,
      md5b64: createHash("md5").update(data).digest("hex"), id: 0, resid: videoObject,
      restype: "video", o: 0, uri: videoObject, url: "", thumb_uri: coverObject, wm_type: 0,
    });
  }

  flush(): void {
    if (this.dirty) {
      saveCredential(`zuiyou:${this.account.mid}`, this.account);
      this.dirty = false;
    }
  }
}

// MARK: - 解析

export function profileFrom(data: Record<string, any>): PlatformProfile | null {
  const member = asRecord(data.member_info);
  const uid = str(member.id ?? member._id ?? data.mid);
  const nickname = str(member.name ?? member.nick);
  if (!uid || !nickname) return null;
  return {
    uid,
    nickname,
    avatarUrl: null,
    handle: str(member.zyid) ?? uid,
    metrics: {
      followers: count(member.fans) ?? 0,
      following: count(member.follows ?? data.follows) ?? 0,
      posts: count(data.posts ?? data.ugcvideo_creates) ?? 0,
      likes_received: count(data.gotlikes) ?? 0,
    },
    extra: {},
  };
}

function millis(value: unknown): number | null {
  const number = count(value);
  if (number === null) return null;
  return number < 10_000_000_000 ? number * 1000 : number;
}

export function postFrom(item: Record<string, any>): PlatformPost {
  const id = str(item.pid ?? item.id ?? item._id) ?? "";
  const images = asArray(item.imgs);
  const videos = asRecord(item.videos);
  const video = asRecord(Object.values(videos)[0]);
  const firstImage = asRecord(images[0]);
  const urls = asRecord(asRecord(firstImage.urls).origin);
  return {
    id,
    type: Object.keys(videos).length ? "video" : images.length ? "image" : "note",
    title: null,
    text: str(item.content ?? item.title),
    coverUrl: str(asArray(video.cover_urls)[0] ?? asArray(urls.urls)[0]),
    url: id ? `https://www.izuiyou.com/detail/${id}` : null,
    visibility: item.private === 1 ? "private" : "public",
    publishedAt: millis(item.ct ?? item.create_time ?? item.publish_time),
    metrics: {
      likes: count(item.likes) ?? 0,
      comments: count(item.reviews) ?? 0,
      shares: count(item.share) ?? 0,
    },
    extra: {},
  };
}

// MARK: - 适配器

function clientOf(account: Account): ZuiyouClient {
  const data = loadCredential(account.id);
  if (!data) throw PlatformError.loginRequired();
  try {
    return new ZuiyouClient(normalizeAccount(data));
  } catch {
    throw PlatformError.loginRequired();
  }
}

export async function identify(credentialData: unknown): Promise<{ profile: PlatformProfile; account: ZuiyouAccount }> {
  const account = normalizeAccount(credentialData);
  const client = new ZuiyouClient(account);
  const data = await client.profile();
  client.flush();
  const profile = profileFrom(data);
  if (!profile) throw PlatformError.failed("最右凭据没有返回账号资料");
  return { profile, account: client.account };
}

export async function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  const client = clientOf(account);
  const data = await client.profile();
  client.flush();
  return profileFrom(data);
}

export async function fetchPosts(account: Account, _cursor: string | null): Promise<PostPage> {
  const client = clientOf(account);
  const data = await client.posts();
  client.flush();
  const list = asArray(data.list);
  const posts = list.map((item) => postFrom(asRecord(item)));
  const offset = Number(data.offset ?? data.next_offset ?? 0);
  return { posts, nextCursor: offset && offset !== Number(_cursor ?? 0) ? String(offset) : null };
}

export async function feed(account: Account, _cursor: string | null): Promise<PostPage> {
  const client = clientOf(account);
  const data = await client.feed();
  client.flush();
  const list = asArray(data.list ?? data.data ?? data.items);
  return { posts: list.map((item) => postFrom(asRecord(item))), nextCursor: null };
}

export async function search(account: Account, keyword: string): Promise<PostPage> {
  const client = clientOf(account);
  const data = await client.search(keyword);
  client.flush();
  const list = asArray(data.list);
  return { posts: list.map((item) => postFrom(asRecord(item))), nextCursor: null };
}

export async function setVisibility(account: Account, id: string, isPrivate: boolean): Promise<void> {
  const client = clientOf(account);
  await client.setPrivate(Number(id), isPrivate);
  client.flush();
}

export async function deletePost(account: Account, id: string): Promise<void> {
  const client = clientOf(account);
  await client.deletePost(Number(id));
  client.flush();
}

export interface ZuiyouDraft {
  text: string;
  image: string | null;
  video: string | null;
  width: number;
  height: number;
  dryRun: boolean;
}

export async function publish(account: Account, draft: ZuiyouDraft): Promise<{ postId: string | null; dryRun?: boolean }> {
  if (!draft.text.trim()) throw PlatformError.failed("正文不能为空");
  if (draft.dryRun) return { dryRun: true, postId: null };
  const client = clientOf(account);
  const result = draft.video
    ? await client.publishVideo(draft.video, draft.text, draft.width, draft.height)
    : draft.image
      ? await client.publishImage(draft.image, draft.text)
      : await client.publishText(draft.text);
  client.flush();
  const data = asRecord(result.data);
  return { postId: str(data.pid ?? data.id ?? data.post_id) };
}

// MARK: - 工具

/** 视频没有封面时补一张纯色 PNG */
function solidPng(width: number, height: number): Buffer {
  const chunk = (tag: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(tag), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2; header[10] = 0; header[11] = 0; header[12] = 0;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 120)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

