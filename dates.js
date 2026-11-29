// منطق التواريخ (من غير Firebase) عشان نقدر نختبره.
const pad = n => String(n).padStart(2, "0");

export function localInputValue(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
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

export function dueDate(r) {
  if (r.manualStatus) return null;
  const d = parseDate(r.lastDate || r.cycleStart);
  if (!d) return null;
  if (r.kind === "discount") {
    d.setDate(d.getDate() + 34);
    return d;
  }
  return addMonths(d, 1, getAnchorDay(r, d));
}

// الحقول اللي بتتكتب لما المستخدم يضغط "تمت العملية": الأساس = لحظة الضغط.
export function doneUpdate(now = new Date()) {
  const stamp = localInputValue(now);
  return { lastDate: stamp, cycleStart: stamp, anchorDay: now.getDate(), manualStatus: "" };
}
