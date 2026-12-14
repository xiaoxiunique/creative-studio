import { expect, test } from "bun:test";
import { describeCron } from "../src/shared/cron";

test("cron 写成人话", () => {
  expect(describeCron("0 13 * * *")).toBe("每天 13:00");
  expect(describeCron("0 9,12,15 * * *")).toBe("每天 09:00、12:00、15:00");
  expect(describeCron("0 * * * *")).toBe("每小时整点");
  expect(describeCron("5 */6 * * *")).toBe("每 6 小时（第 5 分）");
  expect(describeCron("*/10 * * * *")).toBe("每 10 分钟");
  expect(describeCron("30 8 * * 1-5")).toBe("工作日 08:30");
  expect(describeCron("0 9 1 * *")).toBe("0 9 1 * *");
});
