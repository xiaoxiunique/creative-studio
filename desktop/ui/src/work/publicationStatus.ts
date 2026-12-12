import type { Publication } from '../../../server/types';
import { platformLabel } from '../meta';

export function publishHint(platforms: (string | undefined)[]) {
  const names = [...new Set(platforms)].flatMap(p => p ? [platformLabel(p)] : []);
  return names.length ? `已选平台：${names.join('、')}。点击「发布到…」即上传。` : '保存视频、封面和文案，或选择账号直接发布。';
}

/** 接口按新→旧返回；每个账号只保留最新一条，避免旧失败记录覆盖新结果。 */
export function latestByAccount(list: Publication[]): Publication[] {
  const map = new Map<string, Publication>();
  for (const publication of list) if (!map.has(publication.accountId)) map.set(publication.accountId, publication);
  return [...map.values()];
}
