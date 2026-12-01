
import { auth, db } from "./firebase.js";

import {
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

import {
  collection,
  addDoc,
  getDocs,
  doc,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  serverTimestamp,
  arrayUnion
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { localInputValue, stampSec, dayKey, parseDate, dueDate, doneUpdate, opsInProgress, opsToday, OPS_PER_CYCLE, OPS_PER_DAY } from "./dates.js";
import { buildReminders, enableNotifications, permissionState, scheduleNative, webCheck, isNative } from "./reminders.js";

const $ = id => document.getElementById(id);

let currentUser = null;
let records = [];
let filter = "all";
let tickTimer = null;
let tickN = 0;
let loading = false;
let authLoading = false;

const pad = n => String(n).padStart(2, "0");
const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;



// يحافظ على يوم الشهر الأصلي قدر الإمكان.



function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[c]);
}

function dateLabel(s) {
  const d = s instanceof Date ? s : parseDate(s);

  return d
    ? new Intl.DateTimeFormat("ar-EG", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
      }).format(d)
    : "—";
}

// متأخر = موعده قبل بداية النهاردة (بالتقويم). موعد النهاردة مش متأخر مهما كانت الساعة.
function startOfToday() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
}

function isOverdue(d) {
  return !!d && +d < +startOfToday();
}

// سجل متأخر أكتر من 60 يوم ومتعلّمش "تمت" = قديم، بيتعد لوحده ومش داخل في المتأخر.
const STALE_MS = 60 * 86400000;
function isStale(d) {
  return isOverdue(d) && +startOfToday() - +d > STALE_MS;
}
function phoneKey(r) { return String(r.phone || "").replace(/\s/g, ""); }

function countdown(r) {
  if (r.manualStatus) {
    return { text: esc(r.manualStatus), cls: "manual" };
  }

  const d = dueDate(r);
  if (!d) return { text: "موعد غير محدد", cls: "manual" };

  if (opsInProgress(r)) {
    const t = opsToday(r), left = OPS_PER_DAY - t;
    return {
      text: `<span class="ops-progress">العمليات ${Number(r.opsDone)}/${OPS_PER_CYCLE}<small>${left > 0 ? `كمّل النهاردة: متبقي ${left}` : "خلصت حصة النهاردة، كمّل بكرة"}</small></span>`,
      cls: left > 0 ? "due" : ""
    };
  }

  let delta = +d - Date.now();
  const overdue = isOverdue(d);
  delta = Math.abs(delta);

  const sec = Math.floor(delta / 1000);
  const days = Math.floor(sec / 86400);
  const hours = Math.floor(sec % 86400 / 3600);
  const mins = Math.floor(sec % 3600 / 60);
  const secs = sec % 60;

  const part = (n, label) => `
    <span class="time-part">
      <b>${n}</b>
      <small>${label}</small>
    </span>`;

  return {
    text: `
      ${overdue ? `<span class="overdue-label">${isStale(d) ? "قديم" : "متأخر"}</span>` : ""}
      <span class="countdown-parts">
        ${part(days, "يوم")}
        ${part(pad(hours), "ساعة")}
        ${part(pad(mins), "دقيقة")}
        ${part(pad(secs), "ثانية")}
      </span>`,
    cls: overdue ? "late" : (+d - Date.now() <= THREE_DAYS ? "due" : "")
  };
}

function message(id, text) {
  const el = $(id);
  if (el) el.textContent = text;
}

function friendly(e) {
  const code = e?.code || "";

  const errors = {
    "auth/invalid-credential": "البريد الإلكتروني أو كلمة المرور غير صحيحة.",
    "auth/invalid-login-credentials": "البريد الإلكتروني أو كلمة المرور غير صحيحة.",
    "auth/user-disabled": "الحساب ده متوقف.",
    "auth/missing-password": "اكتب كلمة المرور.",
    "auth/internal-error": "خطأ مؤقت في الخدمة. جرّب تاني.",
    "auth/network-request-failed": "في مشكلة اتصال بالإنترنت.",
    "auth/user-not-found": "الحساب غير موجود. تأكد من البريد أو أنشئ حسابًا.",
    "auth/wrong-password": "كلمة المرور غير صحيحة.",
    "auth/email-already-in-use": "البريد الإلكتروني مستخدم بالفعل.",
    "auth/weak-password": "كلمة المرور لازم تكون 6 أحرف على الأقل.",
    "auth/invalid-email": "راجع صيغة البريد الإلكتروني.",
    "auth/too-many-requests": "محاولات كثيرة. استنى شوية وجرب تاني.",
    "auth/operation-not-allowed": "طريقة تسجيل الدخول غير مفعّلة في Firebase.",
    "permission-denied": "الصلاحيات مرفوضة. راجع قواعد Firestore.",
    "unavailable": "الخدمة غير متاحة مؤقتًا. حاول مرة أخرى."
  };

  return errors[code] || e?.message || "حصل خطأ غير متوقع.";
}

async function load() {
  if (!currentUser) return;

  const snap = await getDocs(
    query(
      collection(db, "users", currentUser.uid, "numbers"),
      orderBy("createdAt", "desc")
    )
  );

  records = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  render();
  refreshReminders();
}

// تجهيز التنبيهات: الميني بالثانية، والخصم عند أوقات العمليات (لكل رقم).
function reminderItems() {
  return records.filter(r => !r.manualStatus && dueDate(r) && !opsInProgress(r)).map(r => ({
    id: r.id,
    label: r.kind === "discount" ? "الخصم" : "الميني باك",
    exact: r.kind === "mini",
    name: r.name,
    phone: r.phone,
    due: new Date(+dueDate(r))
  }));
}

function reminderList() {
  return buildReminders(reminderItems()).concat(opReminders()).sort((a, b) => a.at - b.at).slice(0, 200);
}

async function refreshReminders() {
  try {
    const list = reminderList();
    if (isNative()) await scheduleNative(list);
    else await webCheck(list.concat(overdueNow()));
  } catch (e) { console.warn("reminders", e); }
  updateNotifyUi();
}

// مواعيد حلّت بالفعل: تتحول لتنبيه واحد عند الفتح على الويب.
function overdueNow() {
  const now = Date.now();
  return records.filter(r => !r.manualStatus && dueDate(r) && +dueDate(r) <= now && now - +dueDate(r) < 2 * 86400000)
    .map(r => ({ id: hashKey(r.id), title: `${r.phone} - موعد ${r.kind === "discount" ? "الخصم" : "الميني باك"}`, body: `${r.name ? r.name + " - " : ""}${r.phone} - الموعد دلوقتي`, at: new Date(+dueDate(r)) }));
}
function hashKey(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % 1000000000 + 1; }

async function updateNotifyUi() {
  const st = await permissionState();
  const btn = $("notifyBtn"), note = $("notifyNote");
  if (!btn) return;
  btn.classList.toggle("hidden", st === "granted" || st === "unsupported");
  const native = isNative();
  note.classList.toggle("hidden", st !== "granted");
  note.textContent = native
    ? "التنبيهات شغالة: الميني قبلها بيوم وساعة ودقيقة وفي الثانية بالظبط، والخصم عند وقت كل عملية حسب إعدادات التذكير، حتى لو التطبيق مقفول."
    : "التنبيهات شغالة أثناء فتح الموقع بس. لتنبيهات والتطبيق مقفول استخدم تطبيق الأندرويد.";
}

$("notifyBtn")?.addEventListener("click", async () => {
  const ok = await enableNotifications();
  if (!ok) alert("التنبيهات متقفلة. فعّلها من إعدادات المتصفح أو التطبيق.");
  refreshReminders();
});

// أرباح الشهر: كل "تمت العملية" بتتسجل في doneLog.
// الربح = عمليات الخصم × 95 + أرقام الميني × 300 (قابلة للتعديل بالضغط على الكارت).
const RATES = { discount: ["profitDiscount", 95], mini: ["profitMini", 300] };
const rateOf = k => Number(localStorage.getItem(RATES[k][0])) || RATES[k][1];
function monthStats() { return monthStatsFor(localInputValue(new Date()).slice(0, 7)); }
function monthStatsFor(mk) {
  const isCur = mk === localInputValue(new Date()).slice(0, 7);
  const out = { discount: 0, mini: 0, phones: new Set() };
  for (const r of records) {
    let n = (r.doneLog || []).filter(x => String(x).slice(0, 7) === mk).length;
    // عمليات الدورة الحالية اللي اتعملت قبل التحديث: العداد opsDone هو المرجع.
    if (isCur && r.kind !== "mini" && Number.isFinite(Number(r.opsDone)) && r.opsDone !== null && r.opsDone !== undefined && String(r.cycleStart || r.lastDate || "").slice(0, 7) === mk) n = Math.max(n, Number(r.opsDone));
    if (n) { out[r.kind === "mini" ? "mini" : "discount"] += n; out.phones.add(phoneKey(r)); }
  }
  return out;
}
function renderMonthStats() {
  const el = $("profitCount");
  if (!el) return;
  const m = monthStats();
  el.textContent = (m.discount * rateOf("discount") + m.mini * rateOf("mini")).toLocaleString("en-US") + " ج";
  $("profitSub").textContent = `${m.phones.size} رقم · خصم ${m.discount} × ${rateOf("discount")} · ميني ${m.mini} × ${rateOf("mini")}`;
}
function editRates() {
  for (const [k, label] of [["discount", "ربح عملية الخصم"], ["mini", "ربح الرقم في الميني"]]) {
    const v = prompt(label + " (جنيه)؟", String(rateOf(k)));
    if (v === null) return;
    const n = Number(String(v).replace(/[^\d.]/g, ""));
    if (n > 0) localStorage.setItem(RATES[k][0], String(n)); else localStorage.removeItem(RATES[k][0]);
  }
  renderMonthStats();
  todaySig = "";
}
$("profitStat")?.addEventListener("click", editRates);
$("ratesBtn")?.addEventListener("click", editRates);

// نسخ الرقم بضغطة.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const t = document.createElement("textarea");
    t.value = text; t.setAttribute("readonly", ""); t.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(t); t.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    t.remove();
    return ok;
  }
}
document.addEventListener("click", async e => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  const ok = await copyText(b.dataset.copy);
  const btn = b.classList.contains("copy-btn") ? b : b.parentElement.querySelector(".copy-btn");
  if (btn) { const old = btn.dataset.l || btn.textContent; btn.dataset.l = old; btn.textContent = ok ? "اتنسخ ✓" : "مش اتنسخ"; setTimeout(() => { btn.textContent = old; }, 1500); }
});

// ===== أوقات عمليات الخصم (لكل رقم أوقاته) =====
const DEF_KEY = "shokr_def_times";
const TIME_RE = /^\d{2}:\d{2}$/;
function defaultTimes() {
  try { const v = JSON.parse(localStorage.getItem(DEF_KEY) || "null"); if (Array.isArray(v) && v.length === 2 && v.every(x => TIME_RE.test(x))) return v; } catch {}
  return ["10:30", "21:30"];
}
const opTimesOf = r => (Array.isArray(r.opTimes) && r.opTimes.length === 2 && r.opTimes.every(x => TIME_RE.test(x))) ? r.opTimes : defaultTimes();
function atTime(t, addDays = 0) {
  const [h, m] = t.split(":").map(Number);
  const d = new Date(); d.setDate(d.getDate() + addDays); d.setHours(h, m, 0, 0); return d;
}
const hm12 = t => { let [h, m] = t.split(":").map(Number); const ap = h >= 12 ? "م" : "ص"; h = h % 12 || 12; return `${h}:${pad(m)} ${ap}`; };
const PREF_KEY = "shokr_rem_prefs";
function getPrefs() {
  let p = {}; try { p = JSON.parse(localStorage.getItem(PREF_KEY) || "{}") || {}; } catch {}
  return { m30: p.m30 !== false, m5: p.m5 !== false, exact: p.exact !== false, late15: p.late15 === true };
}
const PREF_ROWS = [["m30", "قبلها بـ 30 دقيقة", -1800000], ["m5", "قبلها بـ 5 دقايق", -300000], ["exact", "في الميعاد بالظبط (بصوت)", 0], ["late15", "لو عدى الميعاد بربع ساعة", 900000]];
function remPrefsHtml(at) {
  const p = getPrefs();
  return PREF_ROWS.map(([k, label, off]) => `<div class="more-row"><div><b>${label}</b>${at ? `<div class="t-meta">${hm(stampSec(new Date(+at + off)))}</div>` : ""}</div><button class="sw ${p[k] ? "on" : ""}" type="button" data-pref="${k}">${p[k] ? "شغال" : "متوقف"}</button></div>`).join("");
}
// أول عملية لسه ما اتعملتش: النهاردة (أو بكرة لو الحصة خلصت).
function nextOp(r) {
  const t = opTimesOf(r);
  const n = opsInProgress(r) ? opsToday(r) : 0;
  return n < OPS_PER_DAY ? { i: n, at: atTime(t[n]), today: true } : { i: 0, at: atTime(t[0], 1), today: false };
}
function relText(ms) {
  const late = ms <= 0, a = Math.abs(ms), m = Math.floor(a / 60000), h = Math.floor(m / 60);
  const body = h ? `${h} س${m % 60 ? " " + (m % 60) + " د" : ""}` : m ? `${m} د` : `${Math.floor(a / 1000)} ث`;
  return late ? `متأخر ${body}` : `بعد ${body}`;
}

function opReminders() {
  const p = getPrefs(), now = Date.now(), out = [];
  const offs = [[1800000, p.m30, "بعد 30 دقيقة"], [300000, p.m5, "بعد 5 دقايق"], [0, p.exact, "دلوقتي"], [-900000, p.late15, "فات ربع ساعة"]];
  for (const r of records) {
    if (r.kind !== "discount" || r.manualStatus || !isDiscountActive(r)) continue;
    const t = opTimesOf(r), n = opsInProgress(r) ? opsToday(r) : 0;
    const slots = [];
    for (let i = n; i < OPS_PER_DAY; i++) slots.push([i, atTime(t[i])]);
    if (opsInProgress(r)) for (let i = 0; i < OPS_PER_DAY; i++) slots.push([i, atTime(t[i], 1)]);
    for (const [i, at] of slots) for (const [off, on, txt] of offs) {
      const w = new Date(+at - off);
      if (!on || +w <= now) continue;
      out.push({ id: hashKey(r.id + "op" + dayKey(at) + i + off), title: `${r.phone} · عملية ${i + 1} من ${OPS_PER_DAY}`, body: `${r.name ? r.name + " - " : ""}الخصم ${txt}`, at: w });
    }
  }
  return out;
}

// ===== شاشة اليوم =====
const fmtSec = d => new Intl.DateTimeFormat("ar-EG-u-nu-latn", { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }).format(d);
const hm = st => {
  const m = String(st).match(/T(\d{2}):(\d{2})/);
  return m ? hm12(`${m[1]}:${m[2]}`) : "";
};
function clockText(ms) {
  ms = Math.max(0, ms);
  const sec = Math.floor(ms / 1000);
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), x = sec % 60;
  return `${d ? d + "d " : ""}${pad(h)}:${pad(m)}:${pad(x)}`;
}
function tapsOnDay(r, key) { return (r.doneLog || []).filter(x => String(x).slice(0, 10) === key).sort(); }
const TODAY = () => dayKey(new Date());
function daysWord(ms) {
  const d = Math.floor(ms / 86400000);
  if (d >= 1) return d === 1 ? "يوم" : d === 2 ? "يومين" : `${d} أيام`;
  const h = Math.floor(ms / 3600000);
  return h >= 1 ? `${h} ساعة` : "دقائق";
}
// سجل الخصم له دور النهاردة: دورة شغالة، أو موعد دورة جديدة النهاردة أو متأخر (مش قديم).
function isDiscountActive(r) {
  const d = dueDate(r);
  if (!d) return false;
  return opsInProgress(r) || (isOverdue(d) && !isStale(d)) || d.toDateString() === new Date().toDateString();
}

function todayProfit() {
  const key = TODAY();
  let d = 0, m = 0;
  for (const r of records) {
    const n = tapsOnDay(r, key).length;
    if (r.kind === "mini") m += n; else d += n;
  }
  return { ops: d + m, value: d * rateOf("discount") + m * rateOf("mini") };
}

function copyBtn(phone) { return `<button class="t-copy" type="button" data-copy="${esc(phone)}" aria-label="نسخ الرقم">⧉</button>`; }

function miniCard(r) {
  const phone = String(r.phone || "").replace(/\s/g, "");
  const d = dueDate(r), now = Date.now(), over = +d <= now;
  const chip = over ? `<span class="t-chip red">متأخر ${daysWord(now - +d)}</span>` : `<span class="t-chip blue">بعد ${daysWord(+d - now)}</span>`;
  const noSec = String(r.lastDate || r.cycleStart || "").length < 19;
  return `<div class="t-card"><div class="t-row"><div class="t-info"><div class="t-num">${esc(phone)}</div>
    <div class="t-meta">${r.name ? esc(r.name) + " · " : ""}ميني · الموعد ${over ? "كان " : ""}${fmtSec(d)}</div></div>${chip}${copyBtn(phone)}</div>
    <div class="t-exact"><span>${over ? "منذ الموعد" : "باقي"}</span><span class="t-clock" data-tick="${over ? "up" : "down"}" data-ts="${+d}"></span></div>
    ${noSec ? '<div class="t-meta">الثواني مش متسجلة للوقت ده (:00). عدّلها من تاب الأرقام لو محتاجها بالظبط.</div>' : ""}
    <button class="t-big mini" type="button" data-action="done" data-id="${esc(r.id)}">تمت · ${rateOf("mini")} ج</button></div>`;
}

function discountCard(r) {
  const phone = String(r.phone || "").replace(/\s/g, "");
  const inProg = opsInProgress(r);
  const n = inProg ? opsToday(r) : 0;
  const total = inProg ? Number(r.opsDone) : 0;
  const times = opTimesOf(r), nx = nextOp(r), taps = tapsOnDay(r, TODAY());
  let dayN = "";
  if (inProg) {
    const s = parseDate(r.cycleStart || r.lastDate);
    if (s) { const k = Math.round((+atTime("00:00") - +new Date(s.getFullYear(), s.getMonth(), s.getDate())) / 86400000) + 1; if (k >= 1 && k <= 3) dayN = ` · اليوم ${["الأول", "الثاني", "الثالث"][k - 1]} من 3`; }
  }
  const slots = [0, 1].map(i => {
    const tm = `<b>${hm12(times[i])}</b>`;
    if (i < n) return `<div class="t-slot done"><span>عملية ${i + 1}</span>${tm}<span class="st">تمت ✓${taps[i] ? " " + hm(taps[i]) : ""}</span></div>`;
    if (nx.today && i === nx.i) return `<button class="t-slot next" type="button" data-open="${esc(r.id)}"><span>عملية ${i + 1}</span>${tm}<span class="st" data-tick="rel" data-ts="${+nx.at}"></span></button>`;
    return `<div class="t-slot"><span>عملية ${i + 1}</span>${tm}<span class="st">لسه</span></div>`;
  }).join("");
  const full = n >= OPS_PER_DAY;
  const label = full ? `خلصت حصة النهاردة · القادمة بكرة ${hm12(times[0])}`
    : `${inProg ? `تمت العملية ${n + 1} · ${rateOf("discount")} ج` : `ابدأ الدورة · عملية 1 · ${rateOf("discount")} ج`}`;
  const bar = `<div class="t-bar">${Array.from({ length: OPS_PER_CYCLE }, (_, i) => `<i class="${i < total ? "on" : ""}"></i>`).join("")}</div>`;
  const late = !inProg && isOverdue(dueDate(r));
  return `<div class="t-card"><div class="t-row"><div class="t-info"><div class="t-num">${esc(phone)}</div>
    <div class="t-meta">${r.name ? esc(r.name) + " · " : ""}الإجمالي ${total} من ${OPS_PER_CYCLE}${dayN}</div></div>${late ? '<span class="t-chip red">متأخر</span>' : ""}${copyBtn(phone)}</div>${bar}${slots}
    <button class="t-big" type="button" data-action="done" data-id="${esc(r.id)}" ${full ? "disabled" : ""}>${label}</button></div>`;
}

let todaySig = "";
function renderToday() {
  const box = $("viewToday");
  if (!box) return;
  const now = Date.now();
  const live = records.filter(r => !r.manualStatus && dueDate(r));
  const minis = live.filter(r => r.kind === "mini" && !isStale(dueDate(r)) && +dueDate(r) - now <= THREE_DAYS).sort((a, b) => +dueDate(a) - +dueDate(b));
  const lateMinis = minis.filter(r => +dueDate(r) <= now), soonMinis = minis.filter(r => +dueDate(r) > now);
  const discounts = records.filter(r => r.kind === "discount" && !r.manualStatus && isDiscountActive(r));
  const lateDisc = discounts.filter(r => !opsInProgress(r) && isOverdue(dueDate(r)));
  const todayDisc = discounts.filter(r => !lateDisc.includes(r));
  const late = [...lateMinis.map(miniCard), ...lateDisc.map(discountCard)];
  const tp = todayProfit(), mp = monthStats();
  const month = mp.discount * rateOf("discount") + mp.mini * rateOf("mini");
  const hr = new Date().getHours();
  const dateTxt = new Intl.DateTimeFormat("ar-EG", { weekday: "long", day: "numeric", month: "long" }).format(new Date());
  const html = `
    <div class="t-head"><div><h1>${hr < 12 ? "صباح الخير" : "مساء الخير"} يا أحمد</h1><div class="t-sub">${dateTxt}</div></div><div class="t-av">أ</div></div>
    <div class="t-hero"><div><small>ربح النهاردة · ${tp.ops} عملية</small><strong>${tp.value.toLocaleString("en-US")} ج</strong></div>
      <div style="text-align:left"><small>الشهر</small><strong style="font-size:20px">${month.toLocaleString("en-US")} ج</strong></div></div>
    ${late.length ? `<div class="t-sec"><span>متأخر</span><span class="t-pill red">${late.length}</span></div>${late.join("")}` : ""}
    ${soonMinis.length ? `<div class="t-sec"><span>ميني قريب</span><span class="t-pill">${soonMinis.length}</span></div>${soonMinis.map(miniCard).join("")}` : ""}
    <div class="t-sec"><span>خصم النهاردة</span><span class="t-pill">${todayDisc.length} رقم</span></div>
    ${todayDisc.map(discountCard).join("") || '<div class="t-empty">مفيش خصم مستحق النهاردة.</div>'}
    ${!late.length && !soonMinis.length && !todayDisc.length ? '<div class="t-empty">كله خلصان. استمتع بيومك.</div>' : ""}`;
  if (html !== todaySig) { todaySig = html; box.innerHTML = html; }
  tickToday();
}
function tickToday() {
  const now = Date.now();
  document.querySelectorAll("#viewToday [data-tick]").forEach(el => {
    const ts = Number(el.dataset.ts), k = el.dataset.tick;
    const t = k === "rel" ? relText(ts - now) : clockText(k === "up" ? now - ts : ts - now);
    if (el.textContent !== t) el.textContent = t;
    if (k === "rel") el.parentElement.classList.toggle("lateop", ts <= now);
    if (k === "down" && ts <= now) todaySig = "";
  });
  tickTimerView();
}

// ===== شاشة موقّت العملية =====
let timerId = null;
function openTimer(id) { timerId = id; renderTimer(); $("timerView").classList.remove("hidden"); document.body.classList.add("noscroll"); }
function closeTimer() { timerId = null; $("timerView").classList.add("hidden"); document.body.classList.remove("noscroll"); }
function renderTimer() {
  const r = records.find(x => x.id === timerId);
  if (!r) { closeTimer(); return; }
  const nx = nextOp(r), times = opTimesOf(r), n = opsInProgress(r) ? opsToday(r) : 0, taps = tapsOnDay(r, TODAY());
  const done = [0, 1].filter(i => i < n).map(i => `<div class="more-row"><b>العملية ${i + 1}</b><span class="t-meta">${hm12(times[i])} · تمت ✓ ${taps[i] ? hm(taps[i]) : ""}</span></div>`).join("");
  $("timerView").innerHTML = `
    <div class="t-head"><div><h1>موقّت العملية</h1><div class="t-sub"><bdi>${esc(r.phone)}</bdi> · عملية ${nx.i + 1} من ${OPS_PER_DAY}</div></div><button class="t-close" type="button" data-close-timer aria-label="إغلاق">✕</button></div>
    <div class="ring" id="ring"><div class="ring-in"><div class="t-sub">${nx.today ? "باقي على العملية" : "العملية القادمة بكرة"}</div><div class="ring-clock" id="ringClock" data-ts="${+nx.at}"></div><div class="t-sub">الموعد ${hm12(times[nx.i])}</div></div></div>
    <div class="t-card"><b>التذكيرات</b>${remPrefsHtml(nx.at)}</div>
    ${done ? `<div class="t-card">${done}</div>` : ""}
    ${n >= OPS_PER_DAY ? "" : `<button class="t-big" type="button" data-action="done" data-id="${esc(r.id)}">${opsInProgress(r) ? `تمت العملية ${n + 1} · ${rateOf("discount")} ج` : `ابدأ الدورة · عملية 1 · ${rateOf("discount")} ج`}</button>`}
    <button class="t-link" type="button" id="editTimesBtn">غيّر وقت العملية</button>
    <div id="editTimes" class="t-card hidden"><div class="two"><div><label>عملية 1</label><input id="eT1" type="time" value="${times[0]}"></div><div><label>عملية 2</label><input id="eT2" type="time" value="${times[1]}"></div></div>
      <button class="t-big" type="button" data-save-times="${esc(r.id)}">حفظ الأوقات لهذا الرقم</button></div>`;
  tickTimerView();
}
function tickTimerView() {
  if (!timerId) return;
  const el = $("ringClock"); if (!el) return;
  const ts = Number(el.dataset.ts), now = Date.now(), left = ts - now;
  const t = (left <= 0 ? "متأخر " : "") + clockText(Math.abs(left));
  if (el.textContent !== t) el.textContent = t;
  el.classList.toggle("lateop", left <= 0);
  // الدايرة: من 6 صباحًا (أو من العملية الأولى) لحد موعد العملية.
  const start = Math.min(+atTime("06:00"), now), pct = left <= 0 ? 100 : Math.max(2, Math.min(100, (now - start) / (ts - start) * 100));
  $("ring").style.background = `conic-gradient(var(--brand) 0 ${pct}%, var(--line) ${pct}% 100%)`;
}

// ===== تاب الأرباح =====
let profOff = 0;
function monthKeyOff(off) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + off); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
function renderProfit() {
  const box = $("viewProfit"); if (!box) return;
  const mk = monthKeyOff(profOff), cur = mk === monthKeyOff(0);
  const m = monthStatsFor(mk);
  const rd = rateOf("discount"), rm = rateOf("mini");
  const total = m.discount * rd + m.mini * rm;
  const days = [], names = new Intl.DateTimeFormat("ar-EG", { weekday: "short" });
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const key = dayKey(d); let v = 0;
    for (const r of records) v += tapsOnDay(r, key).length * (r.kind === "mini" ? rm : rd);
    days.push({ v, label: names.format(d) });
  }
  const max = Math.max(1, ...days.map(x => x.v));
  const recent = [];
  for (const r of records) for (const s of (r.doneLog || [])) recent.push({ s: String(s), phone: r.phone, mini: r.kind === "mini" });
  recent.sort((a, b) => b.s.localeCompare(a.s));
  const mname = new Intl.DateTimeFormat("ar-EG", { month: "long", year: "numeric" }).format(new Date(Number(mk.slice(0, 4)), Number(mk.slice(5)) - 1, 1));
  box.innerHTML = `
    <div class="t-head"><h1>الأرباح</h1><div class="pm"><button class="t-copy" data-pm="-1" type="button">›</button><span>${mname}</span><button class="t-copy" data-pm="1" type="button" ${cur ? "disabled" : ""}>‹</button></div></div>
    <div class="t-hero"><div><small>ربح الشهر</small><strong>${total.toLocaleString("en-US")} ج</strong></div><div style="text-align:left"><small>${m.discount + m.mini} عملية</small><strong style="font-size:16px">${m.phones.size} رقم</strong></div></div>
    <div class="two"><div class="t-card"><div class="t-meta">خصم</div><div class="big2">${(m.discount * rd).toLocaleString("en-US")} ج</div><div class="t-meta">${m.discount} عملية × ${rd}</div></div>
    <div class="t-card"><div class="t-meta">ميني</div><div class="big2">${(m.mini * rm).toLocaleString("en-US")} ج</div><div class="t-meta">${m.mini} عملية × ${rm}</div></div></div>
    <div class="t-card"><b>آخر 7 أيام</b><div class="chart">${days.map(x => `<div title="${x.v}" style="height:${Math.round(x.v / max * 100)}px"></div>`).join("")}</div><div class="lbl">${days.map(x => `<span>${x.label}</span>`).join("")}</div></div>
    <div class="t-card"><b>آخر العمليات</b>${recent.slice(0, 8).map(x => `<div class="more-row"><div><b dir="ltr">${esc(x.phone)}</b><div class="t-meta">${x.s.slice(5, 10).replace("-", "/")} ${hm(x.s)}</div></div><b class="green-text">${x.mini ? rm : rd} ج</b></div>`).join("") || '<div class="t-empty">لسه مفيش عمليات مسجلة.</div>'}</div>`;
}
function renderMore() {
  $("moreUser").textContent = currentUser?.email || "";
  $("remPrefsMore").innerHTML = remPrefsHtml();
  const d = defaultTimes();
  $("defT1").value = d[0]; $("defT2").value = d[1];
  updateNotifyUi();
}

const VIEWS = { today: "viewToday", numbers: "viewNumbers", profit: "viewProfit", more: "viewMore" };
let currentTab = "today";
function showTab(name) {
  currentTab = name;
  for (const [k, id] of Object.entries(VIEWS)) $(id).classList.toggle("hidden", k !== name);
  document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
  $("fab").classList.toggle("hidden", name === "profit" || name === "more");
  if (name === "numbers") render(); else if (name === "today") renderToday(); else if (name === "profit") renderProfit(); else renderMore();
  window.scrollTo({ top: 0 });
}
document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));

// ورقة الإضافة والتعديل.
function openSheet() { $("addPanel").classList.add("open"); $("sheetBack").classList.remove("hidden"); }
function closeSheet() { $("addPanel").classList.remove("open"); $("sheetBack").classList.add("hidden"); }
$("fab").addEventListener("click", () => { resetForm(); openSheet(); });
$("closeSheet").addEventListener("click", closeSheet);
$("sheetBack").addEventListener("click", closeSheet);
$("kind").addEventListener("change", () => $("opTimesBox").classList.toggle("hidden", $("kind").value !== "discount"));

// أزرار الشاشات الجديدة.
$("appView").addEventListener("click", async e => {
  const t = e.target;
  const open = t.closest("[data-open]"); if (open) { openTimer(open.dataset.open); return; }
  if (t.closest("[data-close-timer]")) { closeTimer(); return; }
  if (t.closest("#editTimesBtn")) { $("editTimes").classList.toggle("hidden"); return; }
  const pref = t.closest("[data-pref]");
  if (pref) {
    const p = getPrefs(); p[pref.dataset.pref] = !p[pref.dataset.pref];
    localStorage.setItem(PREF_KEY, JSON.stringify(p));
    if (timerId) renderTimer();
    if (currentTab === "more") renderMore();
    refreshReminders(); return;
  }
  const pm = t.closest("[data-pm]");
  if (pm && !pm.disabled) { profOff = Math.min(0, profOff + Number(pm.dataset.pm)); renderProfit(); return; }
  const st = t.closest("[data-save-times]");
  if (st) {
    const a = $("eT1").value, b = $("eT2").value, r = records.find(x => x.id === st.dataset.saveTimes);
    if (!r || !TIME_RE.test(a) || !TIME_RE.test(b)) return;
    st.disabled = true;
    try {
      await updateDoc(doc(db, "users", currentUser.uid, "numbers", r.id), { opTimes: [a, b], updatedAt: serverTimestamp() });
      r.opTimes = [a, b]; todaySig = ""; renderToday(); renderTimer(); refreshReminders();
    } catch (err) { alert(friendly(err)); } finally { st.disabled = false; }
  }
});
$("defT1").addEventListener("change", () => localStorage.setItem(DEF_KEY, JSON.stringify([$("defT1").value || "10:30", $("defT2").value || "21:30"])));
$("defT2").addEventListener("change", () => localStorage.setItem(DEF_KEY, JSON.stringify([$("defT1").value || "10:30", $("defT2").value || "21:30"])));
$("exportBtn2").addEventListener("click", () => $("exportBtn").click());

function render() {
  renderToday();
  if (currentTab === "profit") renderProfit();
  const now = Date.now();
  const eligible = records.filter(r => !r.manualStatus && dueDate(r));
  const groups = new Map();

  for (const r of records) {
    const phone = String(r.phone || "").replace(/\s/g, "");
    if (!groups.has(phone)) groups.set(phone, []);
    groups.get(phone).push(r);
  }

  $("totalCount").textContent = groups.size;
  renderMonthStats();

  $("todayCount").textContent = eligible.filter(r =>
    dueDate(r)?.toDateString() === new Date().toDateString()
  ).length;

  // بنعد الأرقام (مش العمليات)، والسجلات القديمة لوحدها.
  $("lateCount").textContent = new Set(
    eligible.filter(r => isOverdue(dueDate(r)) && !isStale(dueDate(r))).map(phoneKey)
  ).size;
  const stalePhones = new Set(
    eligible.filter(r => isStale(dueDate(r))).map(phoneKey)
  );

  const soonPhones = new Set(
    eligible.filter(r => {
      const delta = +dueDate(r) - now;
      return !isOverdue(dueDate(r)) && delta <= THREE_DAYS;
    }).map(r => String(r.phone || "").replace(/\s/g, ""))
  );

  $("soonCount").textContent = soonPhones.size;

  const bar = $("alertBar");
  if (bar) {
    const late = $("lateCount").textContent, today = $("todayCount").textContent;
    const parts = [];
    if (+late) parts.push(`<b>${late}</b> متأخرة`);
    if (stalePhones.size) parts.push(`<b>${stalePhones.size}</b> قديمة`);
    if (+today) parts.push(`<b>${today}</b> مستحقة اليوم`);
    if (soonPhones.size) parts.push(`<b>${soonPhones.size}</b> خلال 3 أيام`);
    bar.innerHTML = parts.length ? "تنبيه: " + parts.join(" · ") : "";
    bar.classList.toggle("hidden", !parts.length);
  }

  const searchText = $("search").value.trim().toLowerCase();

  const visible = [...groups.entries()].filter(([phone, items]) => {
    const first = items[0];

    const matchesSearch =
      `${first.name || ""} ${phone}`.toLowerCase().includes(searchText);

    const matchesFilter = filter === "all" || items.some(r => {
      const d = dueDate(r);

      if (filter === "due") return d && ((isOverdue(d) && !isStale(d)) || d.toDateString() === new Date().toDateString());

      if (filter === "soon") {
        if (!d) return false;
        const delta = +d - now;
        return !isOverdue(d) && delta <= THREE_DAYS;
      }

      return r.kind === filter;
    });

    return matchesSearch && matchesFilter;
  });

  $("shownCount").textContent = `${visible.length} رقم`;
  $("empty").classList.toggle("hidden", visible.length > 0);

  function followupCard(r, kind) {
    const title = kind === "mini" ? "الميني باك" : "الخصم";

    if (!r) {
      return `
        <div class="followup-row missing">
          <strong>${title}</strong>
          <p>المتابعة دي مش موجودة في السجلات.</p>
        </div>`;
    }

    const c = countdown(r);

    return `
      <div class="followup-row">
        <div class="followup-date">
          <span>الموعد القادم</span>
          <strong>${r.manualStatus ? esc(r.manualStatus) : dateLabel(dueDate(r))}</strong>
        </div>
        <div class="countdown ${c.cls}" data-countdown="${esc(r.id)}">
          ${c.text}
        </div>
        <div class="followup-actions">
          <button class="btn secondary" data-action="done" data-id="${esc(r.id)}" type="button">${r.kind === "discount" ? (opsInProgress(r) ? `تمت عملية ${Number(r.opsDone) + 1} من ${OPS_PER_CYCLE}` : "تمت عملية 1 من " + OPS_PER_CYCLE) : "تمت العملية"}</button>
          <button class="btn secondary" data-action="edit" data-id="${esc(r.id)}" type="button">تعديل</button>
          <button class="btn danger" data-action="delete" data-id="${esc(r.id)}" type="button">حذف</button>
        </div>
      </div>`;
  }

  $("records").innerHTML = visible.map(([phone, items]) => {
    const mini = items.find(r => r.kind === "mini");
    const discount = items.find(r => r.kind === "discount");
    const first = items[0];

    return `
      <article class="record grouped-record">
        <div class="record-head">
          <div class="record-identity">
            <div class="record-name">${esc(first.name || "بدون اسم")}</div>
            <div class="phone-row">
              <button class="phone copy-phone" type="button" dir="ltr" data-copy="${esc(phone)}" aria-label="انسخ الرقم">${esc(phone)}</button>
              <button class="btn secondary copy-btn" type="button" data-copy="${esc(phone)}">نسخ</button>
            </div>
          </div>
        </div>
        <div class="followups">
          <section class="followup-section mini-section">
            <h3>الميني باك</h3>
            ${followupCard(mini, "mini")}
          </section>
          <section class="followup-section discount-section">
            <h3>الخصم</h3>
            ${followupCard(discount, "discount")}
          </section>
        </div>
      </article>`;
  }).join("");
}

function resetForm() {
  $("numberForm").reset();
  $("editId").value = "";
  $("lastDate").value = stampSec();
  const dt = defaultTimes(); $("opT1").value = dt[0]; $("opT2").value = dt[1];
  $("opTimesBox").classList.remove("hidden");
  $("formTitle").textContent = "إضافة سجل جديد";
  $("cancelEdit").classList.add("hidden");
  message("formMsg", "");
}

// إضافة سجل أو تعديل سجل موجود.
$("numberForm").addEventListener("submit", async e => {
  e.preventDefault();

  if (!currentUser || loading) return;

  const submitBtn = $("numberForm").querySelector('button[type="submit"]');
  const id = $("editId").value;
  const phone = $("phone").value.trim().replace(/\s+/g, "");
  const name = $("personName").value.trim();
  const kind = $("kind").value;
  const lastDate = $("lastDate").value;
  const manualStatus = $("manualStatus").value;
  const parsed = parseDate(lastDate);

  if (!phone || !parsed) {
    message("formMsg", "اكتب رقم الهاتف وحدد تاريخ آخر عملية صحيحًا.");
    return;
  }

  // نعتمد يوم التاريخ الذي أدخله المستخدم.
  const anchorDay = parsed.getDate();

  const data = {
    phone,
    name,
    kind,
    lastDate,
    cycleStart: lastDate,
    manualStatus: manualStatus || "",
    anchorDay,
    updatedAt: serverTimestamp()
  };
  if (kind === "discount") data.opTimes = [TIME_RE.test($("opT1").value) ? $("opT1").value : defaultTimes()[0], TIME_RE.test($("opT2").value) ? $("opT2").value : defaultTimes()[1]];

  loading = true;
  if (submitBtn) submitBtn.disabled = true;

  try {
    if (id) {
      await updateDoc(
        doc(db, "users", currentUser.uid, "numbers", id),
        data
      );
    } else {
      const exists = records.some(r =>
        String(r.phone || "").replace(/\s/g, "") === phone &&
        r.kind === kind
      );

      if (exists) {
        message("formMsg", "السجل ده موجود بالفعل لنفس الرقم ونوع المتابعة.");
        return;
      }

      await addDoc(
        collection(db, "users", currentUser.uid, "numbers"),
        { ...data, createdAt: serverTimestamp() }
      );
    }

    resetForm();
    closeSheet();
    await load();
  } catch (e) {
    message("formMsg", friendly(e));
  } finally {
    loading = false;
    if (submitBtn) submitBtn.disabled = false;
  }
});

$("cancelEdit").addEventListener("click", () => { resetForm(); closeSheet(); });

// أزرار التعديل وتسجيل العملية والحذف.
$("appView").addEventListener("click", async e => {
  const b = e.target.closest("button[data-action]");
  if (!b || !currentUser || b.disabled) return;

  const r = records.find(x => x.id === b.dataset.id);
  if (!r) return;

  if (b.dataset.action === "edit") {
    $("editId").value = r.id;
    $("personName").value = r.name || "";
    $("phone").value = r.phone || "";
    $("kind").value = r.kind || "discount";
    $("lastDate").value = (r.lastDate || r.cycleStart || "").slice(0, 19);
    $("manualStatus").value = r.manualStatus || "";
    $("formTitle").textContent = "تعديل السجل";
    $("cancelEdit").classList.remove("hidden");
    const ot = opTimesOf(r); $("opT1").value = ot[0]; $("opT2").value = ot[1];
    $("opTimesBox").classList.toggle("hidden", r.kind === "mini");
    openSheet();
    return;
  }

  if (b.dataset.action === "done") {
    if (!confirm("تأكيد تسجيل العملية الآن؟")) return;

    b.disabled = true;

    try {
      // القاعدة الجديدة: وقت الضغط على "تمت العملية" هو أساس الموعد القادم.
      const now = new Date();
      const patch = doneUpdate(now, r);
      const stamp = localInputValue(now) + ":" + String(now.getSeconds()).padStart(2, "0") + "." + String(now.getMilliseconds()).padStart(3, "0");

      await updateDoc(
        doc(db, "users", currentUser.uid, "numbers", r.id),
        { ...patch, doneLog: arrayUnion(stamp), updatedAt: serverTimestamp() }
      );

      // تحديث الشاشة فورًا من نفس القيم، ثم إعادة تحميل من قاعدة البيانات.
      Object.assign(r, patch, { doneLog: [...(r.doneLog || []), stamp] });
      closeTimer();
      todaySig = "";
      render();
      refreshReminders();
      await load();
    } catch (e) {
      alert(friendly(e));
    } finally {
      b.disabled = false;
    }
  }

  if (b.dataset.action === "delete") {
    if (!confirm(
      `حذف متابعة ${r.kind === "discount" ? "الخصم" : "الميني باك"} للرقم ${r.phone} نهائيًا؟`
    )) return;

    b.disabled = true;

    try {
      await deleteDoc(
        doc(db, "users", currentUser.uid, "numbers", r.id)
      );
      await load();
    } catch (e) {
      alert(friendly(e));
    } finally {
      b.disabled = false;
    }
  }
});

// البحث والفلاتر.
$("search").addEventListener("input", render);

document.querySelectorAll(".filter").forEach(b => {
  b.addEventListener("click", () => {
    filter = b.dataset.filter;

    document.querySelectorAll(".filter").forEach(x => {
      x.classList.toggle("active", x === b);
    });

    render();
  });
});

function showSoonRecords() {
  filter = "soon";

  document.querySelectorAll(".filter").forEach(button => {
    button.classList.toggle("active", button.dataset.filter === "soon");
  });

  render();

  $("records").scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
}

if ($("soonStat")) {
  $("soonStat").addEventListener("click", showSoonRecords);

  $("soonStat").addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      showSoonRecords();
    }
  });
}

// تصدير نسخة CSV احتياطية.
$("exportBtn").addEventListener("click", () => {
  const cols = [
    "id", "name", "phone", "kind", "lastDate",
    "cycleStart", "manualStatus", "anchorDay", "createdAt", "updatedAt"
  ];

  const q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;

  const csv = "\uFEFF" + [
    cols.join(","),
    ...records.map(r => cols.map(k => {
      const v = k === "createdAt" || k === "updatedAt"
        ? (r[k]?.toDate?.()?.toISOString?.() || r[k] || "")
        : r[k];

      return q(v);
    }).join(","))
  ].join("\r\n");

  const url = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" })
  );

  const a = document.createElement("a");
  a.href = url;
  a.download = `shokr-tracker-backup-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
  message("importMsg", `تم تجهيز نسخة احتياطية تضم ${records.length} سجلًا.`);
});

// فحص السجلات المكررة دون حذف أي بيانات.
$("auditBtn").addEventListener("click", () => {
  const groups = new Map();

  for (const r of records) {
    const key = `${String(r.phone || "").replace(/\s/g, "")}|${r.kind || "unknown"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  const dup = [...groups.entries()].filter(([, a]) => a.length > 1);
  const box = $("auditBox");

  box.classList.remove("hidden");

  box.innerHTML = dup.length
    ? `<strong>تم العثور على ${dup.length} مجموعة مكررة.</strong>
       <p>لم يتم حذف أو تعديل أي بيانات.</p>
       <ul>${dup.slice(0, 30).map(([k, a]) =>
         `<li>${esc(k)}: ${a.length} سجلات</li>`
       ).join("")}</ul>`
    : `<strong>لم يظهر أي تكرار حسب رقم الهاتف ونوع المتابعة.</strong>
       <p>لم يتم تعديل أي بيانات.</p>`;
});

$("importBtn").addEventListener("click", () => {
  alert("قائمة الأرقام الأصلية غير موجودة في هذا الملف. لم تتم إضافة أو حذف أي سجل.");
});

// التحقق من بيانات الحساب.
function validateCredentials() {
  const emailInput = $("email");
  const passwordInput = $("password");
  const email = emailInput.value.trim();

  if (!email || !emailInput.checkValidity()) {
    message("authMsg", "اكتب بريدًا إلكترونيًا صحيحًا.");
    emailInput.focus();
    return null;
  }

  if (!passwordInput.value || passwordInput.value.length < 6) {
    message("authMsg", "كلمة المرور لازم تكون 6 أحرف على الأقل.");
    passwordInput.focus();
    return null;
  }

  return { email, password: passwordInput.value };
}

// تفضيل البريد المحفوظ + إظهار كلمة المرور.
$("pwToggle")?.addEventListener("click", () => {
  const p = $("password"), show = p.type === "password";
  p.type = show ? "text" : "password";
  $("pwToggle").textContent = show ? "إخفاء" : "إظهار";
});

// تسجيل الدخول.
$("authForm").addEventListener("submit", async e => {
  e.preventDefault();

  if (authLoading) return;

  const credentials = validateCredentials();
  if (!credentials) return;

  const button = $("loginBtn");
  authLoading = true;
  button.disabled = true;
  message("authMsg", "جارٍ تسجيل الدخول...");

  try {
    await signInWithEmailAndPassword(
      auth,
      credentials.email,
      credentials.password
    );

    message("authMsg", "");
  } catch (e) {
    message("authMsg", friendly(e));
  } finally {
    authLoading = false;
    button.disabled = false;
  }
});

// إنشاء حساب جديد.
$("signupBtn").addEventListener("click", async () => {
  if (authLoading) return;

  const credentials = validateCredentials();
  if (!credentials) return;

  const button = $("signupBtn");
  authLoading = true;
  button.disabled = true;
  message("authMsg", "جارٍ إنشاء الحساب...");

  try {
    await createUserWithEmailAndPassword(
      auth,
      credentials.email,
      credentials.password
    );

    message("authMsg", "تم إنشاء الحساب بنجاح.");
  } catch (e) {
    message("authMsg", friendly(e));
  } finally {
    authLoading = false;
    button.disabled = false;
  }
});

// استعادة كلمة المرور.
if ($("forgotPasswordBtn")) {
  $("forgotPasswordBtn").addEventListener("click", async () => {
    const emailInput = $("email");
    const email = emailInput.value.trim();

    if (!email || !emailInput.checkValidity()) {
      message("authMsg", "اكتب بريدك الإلكتروني الصحيح أولًا.");
      emailInput.focus();
      return;
    }

    const button = $("forgotPasswordBtn");
    button.disabled = true;
    message("authMsg", "جارٍ إرسال رسالة استعادة كلمة المرور...");

    try {
      await sendPasswordResetEmail(auth, email);

      message(
        "authMsg",
        "لو البريد مسجل، هتوصلك رسالة استعادة كلمة المرور. راجع الوارد والرسائل غير المرغوب فيها."
      );
    } catch (e) {
      message("authMsg", friendly(e));
    } finally {
      button.disabled = false;
    }
  });
}

// تسجيل الخروج.
$("logoutBtn").addEventListener("click", async () => {
  try {
    await signOut(auth);
  } catch (e) {
    message("formMsg", friendly(e));
  }
});

// متابعة حالة تسجيل الدخول.
onAuthStateChanged(auth, async user => {
  currentUser = user;

  $("authView").classList.toggle("hidden", !!user);
  $("appView").classList.toggle("hidden", !user);

  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }

  if (user) {
    $("userBadge").textContent = user.email || "متصل";
    resetForm();

    try {
      await load();

      showTab(currentTab);
      tickTimer = setInterval(() => {
        if (currentTab === "numbers") render();
        else if (currentTab === "today") { tickToday(); if (!todaySig || ++tickN % 30 === 0) renderToday(); }
        else tickTimerView();
      }, 1000);
    } catch (e) {
      message("formMsg", friendly(e));
    }
  } else {
    records = [];
    $("records").innerHTML = "";
  }
});


if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol) && !window.Capacitor?.isNativePlatform?.()) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
setInterval(() => { if (!isNative() && currentUser && records.length) refreshReminders(); }, 60000);
