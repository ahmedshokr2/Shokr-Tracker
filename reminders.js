// تنبيهات المواعيد.
// - داخل التطبيق (APK): إشعارات محلية مجدولة على الجهاز، تشتغل حتى لو التطبيق مقفول.
// - على الويب/PWA: إشعار أثناء فتح الموقع فقط (مفيش Push بدون سيرفر).
const LN = () => window.Capacitor?.Plugins?.LocalNotifications;
export const isNative = () => !!(window.Capacitor?.isNativePlatform?.());

const DAY = 86400000;
const KEY = "shokr_notified_v1";

function hashId(s) {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h) % 1000000000 + 1;
}

// items: [{id, label, phone, due:Date}]
export function buildReminders(items) {
  const now = Date.now();
  const out = [];
  for (const it of items) {
    const t = +it.due;
    const title = `${it.phone} - موعد ${it.label}`;
    if (it.exact) {
      // ميني: تنبيهات بالثانية قبل الموعد بيوم وساعة ودقيقة وفي الموعد بالظبط.
      const who2 = it.name ? `${it.name} - ${it.phone}` : it.phone;
      for (const [off, tag, txt] of [[DAY, "e1", "بعد يوم"], [3600000, "e2", "بعد ساعة"], [60000, "e3", "بعد دقيقة"], [0, "e4", "دلوقتي بالظبط"]]) {
        const at = new Date(t - off);
        if (+at > now) out.push({ id: hashId(it.id + tag), title: off ? `ميني ${txt}: ${it.phone}` : `ميني دلوقتي: ${it.phone}`, body: `${who2} - الميني ${txt}`, at });
      }
      continue;
    }
    const who = it.name ? `${it.name} - ${it.phone}` : it.phone;
    // قبل الموعد بيوم، الساعة 9 صباحًا بتوقيت الجهاز.
    const pre = new Date(t - DAY); pre.setHours(9, 0, 0, 0);
    if (+pre > now && +pre < t) out.push({ id: hashId(it.id + "p"), title: "بكرة: " + title, body: `${who} - الموعد بكرة`, at: pre });
    if (t > now) out.push({ id: hashId(it.id + "d"), title, body: `${who} - الموعد دلوقتي`, at: new Date(t) });
  }
  return out.sort((a, b) => a.at - b.at).slice(0, 200);
}

export async function enableNotifications() {
  if (isNative() && LN()) {
    const r = await LN().requestPermissions();
    // أندرويد 12+: تنبيه بالثانية محتاج إذن المنبهات الدقيقة.
    try {
      const ex = await LN().checkExactNotificationSetting?.();
      if (ex && ex.exact_alarm !== "granted") await LN().changeExactNotificationSetting?.();
    } catch {}
    return r.display === "granted";
  }
  if (!("Notification" in window)) return false;
  return (await Notification.requestPermission()) === "granted";
}

export async function permissionState() {
  if (isNative() && LN()) return (await LN().checkPermissions()).display;
  if (!("Notification" in window)) return "unsupported";
  return Notification.permission === "default" ? "prompt" : Notification.permission;
}

// APK: نلغي القديم ونجدول من جديد في كل تحميل للبيانات.
export async function scheduleNative(reminders) {
  const ln = LN();
  if (!isNative() || !ln) return false;
  if ((await ln.checkPermissions()).display !== "granted") return false;
  const pending = await ln.getPending();
  if (pending.notifications.length) await ln.cancel({ notifications: pending.notifications });
  if (reminders.length) {
    await ln.schedule({
      notifications: reminders.map(r => ({
        id: r.id, title: r.title, body: r.body,
        schedule: { at: r.at, allowWhileIdle: true }
      }))
    });
  }
  return true;
}

// ويب: بينبّه أثناء فتح الصفحة بس، مرة واحدة لكل موعد.
export async function webCheck(reminders) {
  if (isNative() || !("Notification" in window) || Notification.permission !== "granted") return;
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
  const now = Date.now();
  for (const r of reminders) {
    if (+r.at <= now && now - +r.at < 2 * DAY && !seen[r.id]) {
      seen[r.id] = now;
      try {
        const reg = await navigator.serviceWorker?.getRegistration();
        if (reg) reg.showNotification(r.title, { body: r.body, tag: String(r.id), dir: "rtl", lang: "ar", icon: "./icon.svg" });
        else new Notification(r.title, { body: r.body, dir: "rtl", lang: "ar" });
      } catch {}
    }
  }
  for (const k of Object.keys(seen)) if (now - seen[k] > 30 * DAY) delete seen[k];
  localStorage.setItem(KEY, JSON.stringify(seen));
}
