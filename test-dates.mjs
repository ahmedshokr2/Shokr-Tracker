import assert from "node:assert/strict";
import { dueDate, doneUpdate, localInputValue, opsInProgress } from "./dates.js";
const L = (y, m, d, h = 10, mi = 30) => new Date(y, m - 1, d, h, mi);
const same = (a, b) => assert.equal(localInputValue(a), localInputValue(b));
// Old cycle long overdue; user taps done now.
const now = L(2026, 11, 29, 20, 5);
for (const kind of ["discount", "mini"]) {
  const rec = { kind, lastDate: "2026-09-01T09:00", cycleStart: "2026-09-01T09:00", anchorDay: 1, manualStatus: "متاح" };
  Object.assign(rec, doneUpdate(now, rec));
  assert.equal(rec.lastDate, "2026-11-29T20:05");
  assert.equal(rec.manualStatus, "");
  if (kind === "discount") { assert.ok(opsInProgress(rec)); same(dueDate(rec, now), L(2026, 11, 29, 0, 0)); } // دورة شغالة، متبقي عملية النهاردة
  else same(dueDate(rec), L(2026, 12, 29, 20, 5)); // same day next month
}
// Mini end-of-month clamp: done on Jan 31 -> Feb 28; Dec 31 -> Jan 31.
same(dueDate({ kind: "mini", ...doneUpdate(L(2027, 1, 31, 8, 0)) }), L(2027, 2, 28, 8, 0));
same(dueDate({ kind: "mini", ...doneUpdate(L(2026, 12, 31, 8, 0)) }), L(2027, 1, 31, 8, 0));
// Discount crossing month/year.
// 6 عمليات: عمليتين في اليوم، الموعد القادم 34 يوم من أول عملية.
{
  const rec = { kind: "discount", lastDate: "2026-09-01T09:00" };
  const days = [L(2026, 12, 20, 8, 0), L(2026, 12, 20, 8, 5), L(2026, 12, 21, 9, 0), L(2026, 12, 21, 9, 5), L(2026, 12, 22, 9, 0), L(2026, 12, 22, 9, 5)];
  days.forEach((n, i) => {
    Object.assign(rec, doneUpdate(n, rec));
    assert.equal(rec.opsDone, i + 1);
    if (i === 0) same(dueDate(rec, n), L(2026, 12, 20, 0, 0)); // العملية 2 النهاردة
    if (i === 1) same(dueDate(rec, n), L(2026, 12, 21, 0, 0)); // الحصة خلصت، بكرة
  });
  assert.ok(!opsInProgress(rec));
  same(dueDate(rec, days[5]), L(2027, 1, 23, 8, 0)); // +34 يوم من أول عملية
  // سجل قديم من غير opsDone = دورة مكتملة، عملية جديدة تبدأ دورة.
  const old = { kind: "discount", lastDate: "2026-09-01T09:00" };
  assert.ok(!opsInProgress(old));
  assert.equal(doneUpdate(L(2026, 12, 1), old).opsDone, 1);
}
console.log("all date tests passed");
