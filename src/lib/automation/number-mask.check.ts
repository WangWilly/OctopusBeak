import assert from "node:assert/strict";
import { test } from "node:test";
import { maskNumbers } from "./number-mask.ts";

test("masking catches full-width digits and any separator, and keeps short numbers", () => {
  assert.equal(maskNumbers("錯誤 503，版本 0.9.5"), "錯誤 503，版本 0.9.5");
  for (const card of ["４３１１２２２２３３３３４４４４", "4311 - 2222 - 3333 - 4444", "4311.2222.3333.4444", "4311－2222－3333－4444", "4311/2222/3333/4444"]) {
    assert.equal(maskNumbers(`卡號 ${card} 失敗`), "卡號 [已遮蔽] 失敗", card);
  }
});
