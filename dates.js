// منطق التواريخ (من غير Firebase) عشان نقدر نختبره.
const pad = n => String(n).padStart(2, "0");

export function localInputValue(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// بنفس الشكل لكن بالثواني (الميني لازم يتسجل بالثانية).
export function stampSec(d = new Date()) {
  return `${localInputValue(d)}:${pad(d.getSeconds())}`;
}

export function parseDate(s) {
  if (!s) return null;
  const value = String(s).trim();
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/);
  if (!match) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const year = Number(match[1]), month = Number(match[2]) - 1, day = Number(match[3]);
  const hour = Number(match[4] || 12), minute = Number(match[5] || 0), second = Number(match[6] || 0);
  const ms = Number((match[7] || "0").padEnd(3, "0"));
  const d = new Date(year, month, day, hour, minute, second, ms);
  if (d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day || d.getHours() !== hour || d.getMinutes() !== minute) return null;
  return d;
}

// يحافظ على يوم الشهر الأصلي قدر الإمكان.
export function addMonths(d, n, anchor) {
  const idx = d.getMonth() + n;
  const year = d.getFullYear() + Math.floor(idx / 12);
  const month = ((idx % 12) + 12) % 12;
  const lastDay = new Date(year, month + 1, 0).getDate();
  const day = Math.min(Number(anchor) || d.getDate(), lastDay);
  return new Date(year, month, day, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}

export function getAnchorDay(r, d) {
  const saved = Number(r.anchorDay);
  return saved >= 1 && saved <= 31 ? saved : d.getDate();
}

// الخصم: 6 عمليات في كل دورة، عمليتين في اليوم ورا بعض، والدورة 34 يوم من أول عملية.
export const OPS_PER_CYCLE = 6;
export const OPS_PER_DAY = 2;
export const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// سجل الخصم فيه دورة شغالة (1 إلى 5 عمليات اتعملت). السجلات القديمة من غير opsDone تعتبر مكتملة.
export function opsInProgress(r) {
  const n = Number(r.opsDone);
  return r.kind === "discount" && !r.manualStatus && n >= 1 && n < OPS_PER_CYCLE;
}

// عمليات النهاردة في الدورة الشغالة.
export function opsToday(r, now = new Date()) {
  return r.opsDay === dayKey(now) ? Number(r.opsToday) || 0 : 0;
}

export function dueDate(r, now = new Date()) {
  if (r.manualStatus) return null;
  const d = parseDate(r.lastDate || r.cycleStart);
  if (!d) return null;
  if (opsInProgress(r)) {
    // لسه في عمليات في الدورة: النهاردة لو الحصة ما خلصتش، وإلا اليوم اللي بعده.
    const day = parseDate(`${r.opsDay || dayKey(d)}T00:00`) || d;
    if (opsToday(r, now) >= OPS_PER_DAY) day.setDate(day.getDate() + 1);
    return day;
  }
  if (r.kind === "discount") {
    d.setDate(d.getDate() + 34);
    return d;
  }
  return addMonths(d, 1, getAnchorDay(r, d));
}

// الحقول اللي بتتكتب لما المستخدم يضغط "تمت العملية".
// الخصم: عملية جوه الدورة الشغالة بتزود العداد وما بتغيرش بداية الدورة. غير كده بتبدأ دورة جديدة.
export function doneUpdate(now = new Date(), r = {}) {
  const stamp = stampSec(now);
  if (r.kind === "mini") return { lastDate: stamp, cycleStart: stamp, anchorDay: now.getDate(), manualStatus: "" };
  if (opsInProgress(r)) {
    return { opsDone: Number(r.opsDone) + 1, opsDay: dayKey(now), opsToday: opsToday(r, now) + 1, manualStatus: "" };
  }
  return { lastDate: stamp, cycleStart: stamp, anchorDay: now.getDate(), manualStatus: "", opsDone: 1, opsDay: dayKey(now), opsToday: 1 };
}
