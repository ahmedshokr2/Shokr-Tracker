import assert from "node:assert/strict";
import { dueDate, doneUpdate, localInputValue } from "./dates.js";
const L = (y, m, d, h = 10, mi = 30) => new Date(y, m - 1, d, h, mi);
const same = (a, b) => assert.equal(localInputValue(a), localInputValue(b));
// Old cycle long overdue; user taps done now.
const now = L(2026, 11, 29, 20, 5);
for (const kind of ["discount", "mini"]) {
  const rec = { kind, lastDate: "2026-09-01T09:00", cycleStart: "2026-09-01T09:00", anchorDay: 1, manualStatus: "متاح" };
  Object.assign(rec, doneUpdate(now));
  assert.equal(rec.lastDate, "2026-11-29T20:05");
  assert.equal(rec.manualStatus, "");
  if (kind === "discount") same(dueDate(rec), L(2027, 1, 2, 20, 5)); // +34 days
  else same(dueDate(rec), L(2026, 12, 29, 20, 5)); // same day next month
}
// Mini end-of-month clamp: done on Jan 31 -> Feb 28; Dec 31 -> Jan 31.
same(dueDate({ kind: "mini", ...doneUpdate(L(2027, 1, 31, 8, 0)) }), L(2027, 2, 28, 8, 0));
same(dueDate({ kind: "mini", ...doneUpdate(L(2026, 12, 31, 8, 0)) }), L(2027, 1, 31, 8, 0));
// Discount crossing month/year.
same(dueDate({ kind: "discount", ...doneUpdate(L(2026, 12, 20, 8, 0)) }), L(2027, 1, 23, 8, 0));
console.log("all date tests passed");
