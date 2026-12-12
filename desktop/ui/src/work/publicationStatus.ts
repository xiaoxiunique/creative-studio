import type { Publication } from '../../../server/types';

/** 接口按新→旧返回；每个账号只保留最新一条，避免旧失败记录覆盖新结果。 */
export function latestByAccount(list: Publication[]): Publication[] {
  const map = new Map<string, Publication>();
  for (const publication of list) if (!map.has(publication.accountId)) map.set(publication.accountId, publication);
  return [...map.values()];
}
