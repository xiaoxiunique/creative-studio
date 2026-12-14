import { describe, expect, test } from "bun:test";
import * as kuaishou from "../src/main/platforms/kuaishou/client";

describe("快手资料", () => {
  test("创作者中心 home/userInfo 的 coreUserInfo：昵称、头像、粉丝", () => {
    const profile = kuaishou.profileFromHome({
      coreUserInfo: { userName: "atom.hu🌈", userId: 3369432401, headUrl: "https://p66.a.kwimgs.com/uhead/a.jpg", fansNum: 28 },
    }, "3369432401");
    expect(profile).toMatchObject({
      uid: "3369432401", nickname: "atom.hu🌈", avatarUrl: "https://p66.a.kwimgs.com/uhead/a.jpg",
      metrics: { followers: 28 },
    });
  });
});

describe("快手视频上传", () => {
  test("分片上传的参数和网页一样用下划线：upload_token / fragment_id / fragment_count", () => {
    const urls = kuaishou.uploadUrls("upload.kuaishouzt.com", "t+1");
    expect(urls.whole).toBe("https://upload.kuaishouzt.com/api/upload?upload_token=t%2B1");
    expect(urls.fragment(2)).toBe("https://upload.kuaishouzt.com/api/upload/fragment?upload_token=t%2B1&fragment_id=2");
    expect(urls.complete(3)).toBe("https://upload.kuaishouzt.com/api/upload/complete?upload_token=t%2B1&fragment_count=3");
  });
});
