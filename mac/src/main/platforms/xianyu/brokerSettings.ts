import { DEFAULT_BROKER_SETTINGS, type BrokerSettings } from "@shared/broker";
import { kvGet, kvSet } from "../../db";

/// 中介设置（每个卖货的闲鱼号一份）：买货用哪个号、默认加价
const key = (accountId: string) => `xianyu_broker:${accountId}`;

export function normalizeBrokerSettings(input: unknown): BrokerSettings {
  const source = (input && typeof input === "object" ? input : {}) as Partial<BrokerSettings>;
  const markup = source.markup;
  const valid = markup && (markup.kind === "add" ? Number.isFinite(markup.cent) && markup.cent >= 0
    : markup.kind === "percent" && Number.isFinite(markup.value) && markup.value >= 0 && markup.value <= 1000);
  return {
    buyerAccountId: typeof source.buyerAccountId === "string" && source.buyerAccountId ? source.buyerAccountId : null,
    markup: valid ? markup : DEFAULT_BROKER_SETTINGS.markup,
  };
}

export const loadBrokerSettings = (accountId: string) => normalizeBrokerSettings(kvGet(key(accountId)));
export const saveBrokerSettings = (accountId: string, value: unknown) => kvSet(key(accountId), normalizeBrokerSettings(value));
