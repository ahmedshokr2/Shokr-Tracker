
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

// تجهيز التنبيهات من نفس حساب المواعيد (من غير ما نغيّر أي بيانات).
function reminderItems() {
  return records.filter(r => !r.manualStatus && dueDate(r)).map(r => ({
    id: r.id,
    label: r.kind === "discount" ? "الخصم" : "الميني باك",
    exact: r.kind === "mini",
    name: r.name,
    phone: r.phone,
    due: new Date(+dueDate(r))
  }));
}

// تذكير خفيف للخصم (مش بالثانية): الساعة 9 مساءً لو لسه في أرقام ناقصها عمليات.
function softReminders() {
  const now = new Date();
  const open = records.filter(r => r.kind === "discount" && opsInProgress(r));
  if (!open.length) return [];
  const pendingToday = open.filter(r => opsToday(r, now) < OPS_PER_DAY).length;
  const at = new Date(now); at.setHours(21, 0, 0, 0);
  let n = pendingToday;
  if (+at <= +now || !pendingToday) { at.setDate(at.getDate() + 1); n = open.length; }
  return [{ id: hashKey("soft-discount"), title: "عمليات الخصم", body: `${n} رقم لسه ناقصها عمليات`, at }];
}

function reminderList() {
  return buildReminders(reminderItems()).concat(softReminders());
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
    ? "التنبيهات شغالة: الميني قبلها بيوم وساعة ودقيقة وفي الثانية بالظبط، والخصم تذكير 9 مساءً، حتى لو التطبيق مقفول."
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
function monthStats() {
  const mk = localInputValue(new Date()).slice(0, 7);
  const out = { discount: 0, mini: 0, phones: new Set() };
  for (const r of records) {
    let n = (r.doneLog || []).filter(x => String(x).slice(0, 7) === mk).length;
    // عمليات الدورة الحالية اللي اتعملت قبل التحديث: العداد opsDone هو المرجع.
    if (r.kind !== "mini" && Number.isFinite(Number(r.opsDone)) && r.opsDone !== null && r.opsDone !== undefined && String(r.cycleStart || r.lastDate || "").slice(0, 7) === mk) n = Math.max(n, Number(r.opsDone));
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
$("profitStat")?.addEventListener("click", () => {
  for (const [k, label] of [["discount", "ربح عملية الخصم"], ["mini", "ربح الرقم في الميني"]]) {
    const v = prompt(label + " (جنيه)؟", String(rateOf(k)));
    if (v === null) return;
    const n = Number(String(v).replace(/[^\d.]/g, ""));
    if (n > 0) localStorage.setItem(RATES[k][0], String(n)); else localStorage.removeItem(RATES[k][0]);
  }
  renderMonthStats();
});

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

// ===== شاشة اليوم =====
const TODAY = () => dayKey(new Date());
const fmtSec = d => new Intl.DateTimeFormat("ar-EG-u-nu-latn", { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }).format(d);
const hm = st => {
  const m = String(st).match(/T(\d{2}):(\d{2})/);
  if (!m) return "";
  let h = Number(m[1]); const ap = h >= 12 ? "م" : "ص"; h = h % 12 || 12;
  return `${h}:${m[2]} ${ap}`;
};
function clockText(ms) {
  ms = Math.max(0, ms);
  const sec = Math.floor(ms / 1000);
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), x = sec % 60;
  return `${d ? d + "d " : ""}${pad(h)}:${pad(m)}:${pad(x)}`;
}
function tapsOnDay(r, key) { return (r.doneLog || []).filter(x => String(x).slice(0, 10) === key).sort(); }

function todayProfit() {
  const key = TODAY();
  let d = 0, m = 0;
  for (const r of records) {
    const n = tapsOnDay(r, key).length;
    if (r.kind === "mini") m += n; else d += n;
  }
  return { ops: d + m, value: d * rateOf("discount") + m * rateOf("mini") };
}

function todayCard(r) {
  const phone = String(r.phone || "").replace(/\s/g, "");
  const copy = `<button class="t-copy" type="button" data-copy="${esc(phone)}" aria-label="نسخ الرقم">⧉</button>`;
  const who = r.name ? esc(r.name) + " · " : "";
  if (r.kind === "mini") {
    const d = dueDate(r), over = +d <= Date.now();
    const noSec = String(r.lastDate || r.cycleStart || "").length < 19;
    return `<div class="t-card"><div class="t-row"><div class="t-info"><div class="t-num">${esc(phone)}</div>
      <div class="t-meta">${who}ميني · الموعد ${fmtSec(d)}</div></div>${copy}</div>
      <div class="t-exact ${over ? "late" : ""}"><small>${over ? "متأخر منذ الموعد" : "باقي على الميني"}</small><div class="t-clock" data-tick="${over ? "up" : "down"}" data-ts="${+d}"></div></div>
      ${noSec ? '<div class="t-meta">الثواني مش متسجلة للوقت ده (:00). عدّلها من تاب الأرقام لو محتاجها بالظبط.</div>' : ""}
      <button class="t-big mini" type="button" data-action="done" data-id="${esc(r.id)}">تمت الميني · ${rateOf("mini")} ج</button></div>`;
  }
  const inProg = opsInProgress(r);
  const n = inProg ? opsToday(r) : 0;
  const total = inProg ? Number(r.opsDone) : 0;
  const taps = tapsOnDay(r, TODAY());
  const slots = [0, 1].map(i => i < n
    ? `<div class="t-slot done"><span>عملية ${i + 1}</span><span class="st">تمت ✓${taps[i] ? " الساعة " + hm(taps[i]) : ""}</span></div>`
    : `<div class="t-slot ${i === n ? "next" : ""}"><span>عملية ${i + 1}</span><span class="st">لسه</span></div>`).join("");
  const full = n >= OPS_PER_DAY;
  const label = full ? "خلصت حصة النهاردة · كمّل بكرة"
    : `${inProg ? `تمت العملية ${total + 1} من ${OPS_PER_CYCLE}` : "ابدأ الدورة · عملية 1"} · ${rateOf("discount")} ج`;
  const bar = `<div class="t-bar">${Array.from({ length: OPS_PER_CYCLE }, (_, i) => `<i class="${i < total ? "on" : ""}"></i>`).join("")}</div>`;
  return `<div class="t-card"><div class="t-row"><div class="t-info"><div class="t-num">${esc(phone)}</div>
    <div class="t-meta">${who}الإجمالي ${total} من ${OPS_PER_CYCLE}</div></div>${copy}</div>${bar}${slots}
    <button class="t-big" type="button" data-action="done" data-id="${esc(r.id)}" ${full ? "disabled" : ""}>${label}</button></div>`;
}

let todaySig = "";
function renderToday() {
  const box = $("viewToday");
  if (!box) return;
  const now = Date.now();
  const live = records.filter(r => !r.manualStatus && dueDate(r));
  const minis = live.filter(r => r.kind === "mini" && !isStale(dueDate(r)) && +dueDate(r) - now <= THREE_DAYS)
    .sort((a, b) => +dueDate(a) - +dueDate(b));
  const discounts = records.filter(r => r.kind === "discount" && !r.manualStatus && dueDate(r) && (opsInProgress(r) ||
      (isOverdue(dueDate(r)) && !isStale(dueDate(r))) || dueDate(r).toDateString() === new Date().toDateString()))
    .sort((a, b) => (opsInProgress(b) ? 1 : 0) - (opsInProgress(a) ? 1 : 0));
  const tp = todayProfit(), mp = monthStats();
  const month = mp.discount * rateOf("discount") + mp.mini * rateOf("mini");
  const html = `
    <div class="t-hero"><div><small>ربح النهاردة · ${tp.ops} عملية</small><strong>${tp.value.toLocaleString("en-US")} ج</strong></div>
      <div style="text-align:left"><small>الشهر</small><strong style="font-size:20px">${month.toLocaleString("en-US")} ج</strong></div></div>
    <div class="t-sec"><span>الميني (بالثانية)</span><span class="t-pill ${minis.some(r => +dueDate(r) <= now) ? "red" : ""}">${minis.length}</span></div>
    ${minis.map(todayCard).join("") || '<div class="t-empty">مفيش ميني مستحق أو قريب.</div>'}
    <div class="t-sec"><span>الخصم</span><span class="t-pill">${discounts.length} رقم</span></div>
    ${discounts.map(todayCard).join("") || '<div class="t-empty">مفيش خصم مستحق النهاردة.</div>'}`;
  if (html !== todaySig) { todaySig = html; box.innerHTML = html; }
  tickToday();
}
function tickToday() {
  const now = Date.now();
  document.querySelectorAll("#viewToday [data-tick]").forEach(el => {
    const ts = Number(el.dataset.ts);
    const t = clockText(el.dataset.tick === "up" ? now - ts : ts - now);
    if (el.textContent !== t) el.textContent = t;
    // لو الميني وصل موعده بنعيد الرسم عشان يتحول لعدّاد "متأخر".
    if (el.dataset.tick === "down" && ts <= now) todaySig = "";
  });
}

let currentTab = "today";
function showTab(name) {
  currentTab = name;
  $("viewToday").classList.toggle("hidden", name !== "today");
  $("viewNumbers").classList.toggle("hidden", name !== "numbers");
  document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
  if (name === "numbers") render(); else renderToday();
  window.scrollTo({ top: 0 });
}
document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));

function render() {
  renderToday();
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

    message("formMsg", "تم الحفظ بنجاح.");
    resetForm();
    await load();
  } catch (e) {
    message("formMsg", friendly(e));
  } finally {
    loading = false;
    if (submitBtn) submitBtn.disabled = false;
  }
});

$("cancelEdit").addEventListener("click", resetForm);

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
    showTab("numbers");
    window.scrollTo({ top: 0, behavior: "smooth" });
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
        else { tickToday(); if (!todaySig || ++tickN % 30 === 0) renderToday(); }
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
