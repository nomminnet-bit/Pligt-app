import { auth, db } from "./firebase-config.js?v=4";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  setDoc,
  onSnapshot,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

// --- STATE ---
const state = {
  tasks: [],
  days: {},
  shopping: [],
  projects: [],
  products: [],
  recipes: [],
  settings: {
    nameMe: "Noah",
    namePartner: "Sofie",
    limitNormal: 5,
    limitBusy: 2
  },
  deviceRole: localStorage.getItem("pligt_role") || "me",
  theme: localStorage.getItem("pligt_theme") || "system",
  accent: localStorage.getItem("pligt_accent") || "auto",
  activeTab: "today",
  activeSubtab: "shopping",
  recipeFilter: "all",
  productSearch: "",
  draftIngredients: [],
  shopRecipeId: null,
  postponeTaskId: null,
  lastUndo: null,
  undoTimer: null,
  catCollapsed: null,
  unsubscribers: []
};

// --- HJÆLPERE (DATO, TEKST, PRIS, KATEGORIER) ---
function formatDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function todayStr() {
  return formatDate(new Date());
}

function parseDate(str) {
  const [y, m, d] = str.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function addDays(dateStr, days) {
  const d = parseDate(dateStr);
  d.setDate(d.getDate() + days);
  return formatDate(d);
}

function formatDanishDate(dateStr, withWeekday = true) {
  const d = parseDate(dateStr);
  const opts = withWeekday
    ? { weekday: "long", day: "numeric", month: "short" }
    : { day: "numeric", month: "short" };
  return d.toLocaleDateString("da-DK", opts);
}

function daysBetween(fromStr, toStr) {
  const ms = parseDate(toStr) - parseDate(fromStr);
  return Math.round(ms / (1000 * 60 * 60 * 24));
}

function formatRelativeDone(dateStr) {
  if (!dateStr) return "";
  const diff = daysBetween(dateStr, todayStr());
  if (diff === 0) return "i dag";
  if (diff === 1) return "i går";
  return `for ${diff} dage siden`;
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeName(str = "") {
  return String(str).trim().toLowerCase();
}

function parsePrice(val) {
  if (val === null || val === undefined || val === "") return null;
  const cleaned = String(val).replace(",", ".").replace(/[^\d.]/g, "");
  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num >= 0 ? Math.round(num * 100) / 100 : null;
}

function formatKr(num) {
  if (num === null || num === undefined || Number.isNaN(num)) return "";
  const rounded = Math.round(num * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded} kr.` : `${rounded.toFixed(2).replace(".", ",")} kr.`;
}

function findProductByName(name) {
  const key = normalizeName(name);
  if (!key) return null;
  return state.products.find((p) => normalizeName(p.name) === key) || null;
}

function getIngredientPrice(ing) {
  const prod = findProductByName(ing.name);
  const unitPrice = prod ? Number(prod.price) : parsePrice(ing.price);
  if (unitPrice === null) return null;
  return unitPrice * (Number(ing.qty) || 1);
}

function getRecipeTotal(ingredients = []) {
  let sum = 0;
  let knownCount = 0;
  ingredients.forEach((ing) => {
    const p = getIngredientPrice(ing);
    if (p !== null) {
      sum += p;
      knownCount++;
    }
  });
  return { total: Math.round(sum * 100) / 100, knownCount, totalCount: ingredients.length };
}

function getPriceTier(total, knownCount) {
  if (knownCount === 0) return { key: "none", label: "Ingen pris", cls: "" };
  if (total <= 60) return { key: "cheap", label: "Billig", cls: "tag-cheap" };
  if (total <= 110) return { key: "medium", label: "Mellem", cls: "tag-medium" };
  return { key: "luxury", label: "Luksus", cls: "tag-luxury" };
}

const SHOP_CATEGORIES = [
  { key: "groent", label: "🥬 Frugt & grønt" },
  { key: "koel", label: "🧀 Køl & mejeri" },
  { key: "koed", label: "🥩 Kød & pålæg" },
  { key: "toer", label: "🍝 Tørvarer & brød" },
  { key: "frost", label: "❄️ Frost" },
  { key: "husholdning", label: "🧻 Husholdning & kat" },
  { key: "andet", label: "🛒 Andet" }
];

function getCategoryLabel(key) {
  return SHOP_CATEGORIES.find((c) => c.key === key)?.label || "🛒 Andet";
}

function haptic(ms = 15) {
  if (navigator.vibrate) navigator.vibrate(ms);
}

// --- TEMA, FARVER & PWA ---
const mediaDark = window.matchMedia("(prefers-color-scheme: dark)");

function applyTheme() {
  const resolved =
    state.theme === "system" ? (mediaDark.matches ? "dark" : "light") : state.theme;
  document.documentElement.setAttribute("data-theme", resolved);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", resolved === "dark" ? "#0f172a" : "#f1f5f9");
  }
}

function applyAccent() {
  let resolved = state.accent;
  if (resolved === "auto") {
    resolved = state.deviceRole === "partner" ? "pink" : "green";
  }
  if (resolved === "neutral") {
    document.documentElement.removeAttribute("data-accent");
  } else {
    document.documentElement.setAttribute("data-accent", resolved);
  }
}

mediaDark.addEventListener("change", () => {
  if (state.theme === "system") applyTheme();
});
applyTheme();
applyAccent();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

// --- FARVER & EJERSKAB ---
function getRoleName(role) {
  return role === "me" ? state.settings.nameMe : state.settings.namePartner;
}

function getOtherRole(role) {
  return role === "me" ? "partner" : "me";
}

function isTaskForRole(task, role) {
  if (task.owner === role) return true;
  if (task.owner === "shared") return true;
  if (task.owner === "alternate") return (task.nextTurn || "me") === role;
  return false;
}

function getOwnerColorKey(owner, nextTurn = null) {
  if (owner === "me") return "me";
  if (owner === "partner") return "partner";
  if (owner === "alternate" && nextTurn) return nextTurn;
  return "shared";
}

function getOwnerTagClass(owner, nextTurn = null) {
  const key = getOwnerColorKey(owner, nextTurn);
  if (key === "me") return "tag-me";
  if (key === "partner") return "tag-partner";
  return "tag-shared";
}

function getOwnerAccentClass(owner, nextTurn = null) {
  const key = getOwnerColorKey(owner, nextTurn);
  if (key === "me") return "owner-accent owner-me";
  if (key === "partner") return "owner-accent owner-partner";
  return "owner-accent owner-shared";
}

function getOwnerLabel(task) {
  if (task.owner === "me") return state.settings.nameMe;
  if (task.owner === "partner") return state.settings.namePartner;
  if (task.owner === "shared") return "Fælles";
  if (task.owner === "alternate") {
    const turn = task.nextTurn || "me";
    return `Skifte-tur (${getRoleName(turn)})`;
  }
  return "";
}

function getSimpleOwnerLabel(owner) {
  if (owner === "me") return state.settings.nameMe;
  if (owner === "partner") return state.settings.namePartner;
  return "Fælles";
}

function getDayStatus(dateStr, role) {
  return state.days[dateStr]?.[role] || "normal";
}

function getStatusLabel(status) {
  if (status === "busy") return "Travl";
  if (status === "away") return "Ikke hjemme";
  return "Normal";
}

function getDayLimit(dateStr, role) {
  const status = getDayStatus(dateStr, role);
  if (status === "away") return 0;
  if (status === "busy") return Number(state.settings.limitBusy) || 0;
  return Number(state.settings.limitNormal) || 5;
}

function getTasksForDate(dateStr, role, excludeTaskId = null) {
  const today = todayStr();
  return state.tasks.filter((t) => {
    if (excludeTaskId && t.id === excludeTaskId) return false;
    if (!isTaskForRole(t, role)) return false;
    if (dateStr === today) return t.dueDate <= today;
    return t.dueDate === dateStr;
  });
}

function getDayLoad(dateStr, role, excludeTaskId = null) {
  return getTasksForDate(dateStr, role, excludeTaskId).reduce(
    (sum, t) => sum + (Number(t.weight) || 1),
    0
  );
}

// --- DOM-ELEMENTER ---
const authScreen = document.getElementById("auth-screen");
const appShell = document.getElementById("app-shell");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");

// --- AUTH ---
onAuthStateChanged(auth, (user) => {
  if (user) {
    authScreen.classList.add("hidden");
    appShell.classList.remove("hidden");
    startListeners();
  } else {
    stopListeners();
    appShell.classList.add("hidden");
    authScreen.classList.remove("hidden");
  }
});

loginForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.classList.add("hidden");
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;
  try {
    await signInWithEmailAndPassword(auth, email, password);
    loginForm.reset();
  } catch (err) {
    loginError.textContent = "Forkert e-mail eller adgangskode. Prøv igen.";
    loginError.classList.remove("hidden");
  }
});

document.getElementById("btn-logout")?.addEventListener("click", () => {
  signOut(auth);
});

// --- FIRESTORE LIVE-SYNKRONISERING ---
function stopListeners() {
  state.unsubscribers.forEach((u) => u());
  state.unsubscribers = [];
}

function startListeners() {
  stopListeners();

  const unsubTasks = onSnapshot(collection(db, "tasks"), (snap) => {
    state.tasks = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name));
    renderAll();
  });

  const unsubDays = onSnapshot(collection(db, "days"), (snap) => {
    const map = {};
    snap.docs.forEach((d) => {
      map[d.id] = d.data();
    });
    state.days = map;
    renderAll();
  });

  const unsubShopping = onSnapshot(collection(db, "shopping"), (snap) => {
    state.shopping = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => Number(!!a.done) - Number(!!b.done) || (b.createdAt || 0) - (a.createdAt || 0));
    renderLists();
    renderNavBadges();
  });

  const unsubProjects = onSnapshot(collection(db, "projects"), (snap) => {
    state.projects = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => Number(!!a.done) - Number(!!b.done) || (b.createdAt || 0) - (a.createdAt || 0));
    renderLists();
  });

  const unsubProducts = onSnapshot(collection(db, "products"), (snap) => {
    state.products = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => a.name.localeCompare(b.name, "da"));
    renderProductDatalist();
    renderLists();
  });

  const unsubRecipes = onSnapshot(collection(db, "recipes"), (snap) => {
    state.recipes = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => a.name.localeCompare(b.name, "da"));
    renderLists();
  });

  const unsubSettings = onSnapshot(doc(db, "meta", "settings"), (snap) => {
    if (snap.exists()) {
      state.settings = { ...state.settings, ...snap.data() };
    }
    syncSettingsInputs();
    renderAll();
  });

  state.unsubscribers.push(
    unsubTasks,
    unsubDays,
    unsubShopping,
    unsubProjects,
    unsubProducts,
    unsubRecipes,
    unsubSettings
  );
}

// --- RENDERING ---
function renderAll() {
  applyAccent();
  renderHeader();
  renderToday();
  renderCatCheck();
  renderWeek();
  renderProductDatalist();
  renderLists();
  renderTasksTab();
  renderNavBadges();
  syncSettingsInputs();
}

function renderNavBadges() {
  const todayCount = getTasksForDate(todayStr(), state.deviceRole).length;
  const shopCount = state.shopping.filter((i) => !i.done).length;

  const bToday = document.getElementById("badge-today");
  const bLists = document.getElementById("badge-lists");

  bToday.textContent = todayCount > 9 ? "9+" : String(todayCount);
  bToday.classList.toggle("hidden", todayCount === 0);

  bLists.textContent = shopCount > 9 ? "9+" : String(shopCount);
  bLists.classList.toggle("hidden", shopCount === 0);
}

function renderHeader() {
  const titles = {
    today: "I dag",
    week: "Ugeplan",
    lists: "Fælles lister",
    tasks: "Faste pligter",
    settings: "Indstillinger"
  };
  document.getElementById("header-title").textContent = titles[state.activeTab];
  document.getElementById("today-date").textContent = formatDanishDate(todayStr(), true);

  const pill = document.getElementById("header-profile-badge");
  document.getElementById("header-profile-name").textContent = getRoleName(state.deviceRole);
  pill.classList.toggle("role-me", state.deviceRole === "me");
  pill.classList.toggle("role-partner", state.deviceRole === "partner");
}

function renderProductDatalist() {
  const dl = document.getElementById("products-datalist");
  if (!dl) return;
  dl.innerHTML = state.products
    .map((p) => `<option value="${escapeHtml(p.name)}">${formatKr(p.price)}</option>`)
    .join("");
}

function renderToday() {
  const today = todayStr();
  const role = state.deviceRole;
  const heroCard = document.querySelector("#view-today .hero-card");
  if (heroCard) {
    heroCard.classList.toggle("role-me", role === "me");
    heroCard.classList.toggle("role-partner", role === "partner");
  }

  const status = getDayStatus(today, role);
  const limit = getDayLimit(today, role);
  const myTasks = getTasksForDate(today, role);
  const load = myTasks.reduce((s, t) => s + (Number(t.weight) || 1), 0);

  document.querySelectorAll("#today-status-pills .pill-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.status === status);
  });

  const loadText = document.getElementById("load-text");
  const loadFill = document.getElementById("load-fill");
  const loadWarning = document.getElementById("load-warning");

  loadText.textContent = `${load} / ${limit} point`;
  const pct = limit === 0 ? (load > 0 ? 100 : 0) : Math.min(100, Math.round((load / limit) * 100));
  loadFill.style.width = `${pct}%`;

  loadText.className = "badge";
  loadFill.className = "progress-fill";

  if (load > limit) {
    loadText.classList.add("over");
    loadFill.classList.add("over");
    loadWarning.textContent =
      status === "away"
        ? "Du er markeret som 'Ikke hjemme' – udskyd roligt dine opgaver."
        : "Dagen er presset. Prøv at få de letteste fra hånden først.";
    loadWarning.classList.remove("hidden");
  } else if (limit > 0 && load >= limit * 0.75) {
    loadText.classList.add("warn");
    loadFill.classList.add("warn");
    loadWarning.classList.add("hidden");
  } else {
    loadText.classList.add("ok");
    loadWarning.classList.add("hidden");
  }

  const listEl = document.getElementById("today-task-list");
  if (myTasks.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Alt klaret for i dag! 🎉</div>`;
  } else {
    listEl.innerHTML = myTasks.map((t) => renderTodayTaskCard(t, false)).join("");
  }

  const otherTasks = state.tasks.filter(
    (t) => t.dueDate <= today && !isTaskForRole(t, role)
  );
  const otherSection = document.getElementById("today-other-section");
  const otherList = document.getElementById("today-other-list");

  if (otherTasks.length === 0) {
    otherSection.classList.add("hidden");
  } else {
    otherSection.classList.remove("hidden");
    otherList.innerHTML = otherTasks.map((t) => renderTodayTaskCard(t, true)).join("");
  }

  // Klaret i dag (med permanent Fortryd-knap)
  const doneToday = state.tasks.filter((t) => t.lastDoneDate === today);
  const doneSection = document.getElementById("today-done-section");
  const doneCount = document.getElementById("today-done-count");
  const doneList = document.getElementById("today-done-list");

  if (doneToday.length === 0) {
    doneSection.classList.add("hidden");
  } else {
    doneSection.classList.remove("hidden");
    doneCount.textContent = String(doneToday.length);
    doneList.innerHTML = doneToday
      .map((t) => {
        const who = t.lastDoneBy || "me";
        return `
          <div class="done-item">
            <div class="done-item-left">
              <span class="done-item-name">✓ ${escapeHtml(t.name)}</span>
              <span class="tag ${getOwnerTagClass(who)}">${escapeHtml(getRoleName(who))}</span>
            </div>
            <button type="button" class="btn-undo-mini" data-action="undo-done" data-id="${t.id}">Fortryd</button>
          </div>
        `;
      })
      .join("");
  }
}

function renderLastDoneLine(task) {
  if (!task.lastDoneDate) return "";
  const rel = formatRelativeDone(task.lastDoneDate);
  const who = task.lastDoneBy ? ` af ${escapeHtml(getRoleName(task.lastDoneBy))}` : "";
  return `<div class="task-last-done">Sidst gjort ${rel}${who}</div>`;
}

function renderTodayTaskCard(task, isOther) {
  const today = todayStr();
  const overdueDays = daysBetween(task.dueDate, today);
  const overdueBadge =
    overdueDays > 0
      ? `<span class="tag overdue-tag">${overdueDays} ${overdueDays === 1 ? "dag" : "dage"} forsinket</span>`
      : "";
  const postponeBadge =
    (task.postponeCount || 0) >= 2
      ? `<span class="tag overdue-tag">Udskudt ${task.postponeCount}x</span>`
      : "";

  const accentCls = getOwnerAccentClass(task.owner, task.nextTurn || "me");
  const tagCls = getOwnerTagClass(task.owner, task.nextTurn || "me");

  return `
    <div class="task-card ${accentCls} ${overdueDays > 0 ? "overdue" : ""}">
      <div class="task-top">
        <div>
          <p class="task-name">${escapeHtml(task.name)}</p>
          <div class="task-meta">
            <span class="tag ${tagCls}">${escapeHtml(getOwnerLabel(task))}</span>
            <span class="tag">${task.weight} pt</span>
            <span class="tag">Hver ${task.intervalDays}. dag</span>
            ${overdueBadge}
            ${postponeBadge}
          </div>
          ${renderLastDoneLine(task)}
        </div>
      </div>
      <div class="task-actions">
        <button class="btn btn-success btn-sm" data-action="complete" data-id="${task.id}">
          ${isOther ? "✓ Overtag & udfør" : "✓ Udført"}
        </button>
        ${
          !isOther
            ? `<button class="btn btn-ghost btn-sm" data-action="postpone" data-id="${task.id}">Udskyd</button>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderWeek() {
  const container = document.getElementById("week-list");
  const today = todayStr();
  const role = state.deviceRole;
  let html = "";

  for (let i = 0; i < 14; i++) {
    const dateStr = addDays(today, i);
    const dayData = state.days[dateStr] || {};
    const myStatus = dayData[role] || "normal";
    const partnerStatus = dayData[getOtherRole(role)] || "normal";
    const load = getDayLoad(dateStr, role);
    const limit = getDayLimit(dateStr, role);

    let levelClass = "";
    if (load > limit) levelClass = "over";
    else if (limit > 0 && load >= limit * 0.75) levelClass = "warn";

    const label =
      i === 0 ? `I dag · ${formatDanishDate(dateStr, false)}`
      : i === 1 ? `I morgen · ${formatDanishDate(dateStr, false)}`
      : formatDanishDate(dateStr, true);

    const statusTags = [];
    if (myStatus !== "normal") statusTags.push(`${getRoleName(role)}: ${getStatusLabel(myStatus)}`);
    if (partnerStatus !== "normal") {
      statusTags.push(`${getRoleName(getOtherRole(role))}: ${getStatusLabel(partnerStatus)}`);
    }

    html += `
      <div class="day-card ${levelClass}" data-date="${dateStr}">
        <div>
          <div class="day-title">${escapeHtml(label)}</div>
          <div class="small muted">
            ${statusTags.length ? escapeHtml(statusTags.join(" · ")) : "Normal dag"}
            ${dayData.note ? ` · "${escapeHtml(dayData.note)}"` : ""}
          </div>
        </div>
        <span class="badge ${levelClass || "ok"}">${load} / ${limit} pt</span>
      </div>
    `;
  }

  container.innerHTML = html;
}

function renderLists() {
  renderShoppingList();
  renderRecipesList();
  renderProductsList();
  renderProjectsList();
}

function renderShoppingList() {
  const shopEl = document.getElementById("shopping-list");
  const clearShopBtn = document.getElementById("btn-clear-shopping");
  const totalBar = document.getElementById("shopping-total-bar");
  const totalAmountEl = document.getElementById("shopping-total-amount");

  const hasDoneShop = state.shopping.some((i) => i.done);
  clearShopBtn.classList.toggle("hidden", !hasDoneShop);

  let remainingSum = 0;
  let hasAnyPrice = false;

  state.shopping.forEach((item) => {
    const prod = findProductByName(item.text);
    const unitPrice = prod ? Number(prod.price) : parsePrice(item.price);
    if (unitPrice !== null) {
      hasAnyPrice = true;
      if (!item.done) remainingSum += unitPrice * (Number(item.qty) || 1);
    }
  });

  if (hasAnyPrice && state.shopping.length > 0) {
    totalBar.classList.remove("hidden");
    totalAmountEl.textContent = `ca. ${formatKr(remainingSum)}`;
  } else {
    totalBar.classList.add("hidden");
  }

  if (state.shopping.length === 0) {
    shopEl.innerHTML = `<div class="empty-state">Listen er tom. Skriv ting I mangler her – eller send en ret over fra Mad-fanen.</div>`;
    return;
  }

  const renderShopRow = (item) => {
    const addedCls = item.addedBy ? getOwnerTagClass(item.addedBy) : "";
    const qty = Number(item.qty) || 1;
    const prod = findProductByName(item.text);
    const unitPrice = prod ? Number(prod.price) : parsePrice(item.price);
    const linePrice = unitPrice !== null ? formatKr(unitPrice * qty) : "";

    return `
      <div class="check-item ${item.done ? "done" : ""}">
        <button class="check-box" data-list-action="toggle-shop" data-id="${item.id}">
          ${item.done ? "✓" : ""}
        </button>
        <div class="check-body">
          <div class="check-title">${escapeHtml(item.text)}</div>
          <div class="task-meta">
            ${item.addedBy ? `<span class="tag ${addedCls}">${escapeHtml(getRoleName(item.addedBy))}</span>` : ""}
            ${item.fromRecipe ? `<span class="tag">${escapeHtml(item.fromRecipe)}</span>` : ""}
          </div>
        </div>
        ${
          !item.done
            ? `<div class="qty-controls">
                <button type="button" class="qty-btn" data-list-action="dec-shop" data-id="${item.id}">−</button>
                <span class="qty-val">${qty}</span>
                <button type="button" class="qty-btn" data-list-action="inc-shop" data-id="${item.id}">+</button>
              </div>`
            : qty > 1 ? `<span class="tag">${qty}x</span>` : ""
        }
        ${linePrice ? `<span class="price-pill">${linePrice}</span>` : ""}
        <button class="icon-delete" title="Slet" data-list-action="del-shop" data-id="${item.id}">✕</button>
      </div>
    `;
  };

  const openItems = state.shopping.filter((i) => !i.done);
  const doneItems = state.shopping.filter((i) => i.done);
  let html = "";

  SHOP_CATEGORIES.forEach((cat) => {
    const group = openItems.filter((item) => {
      const prod = findProductByName(item.text);
      const itemCat = prod?.category || item.category || "andet";
      return itemCat === cat.key;
    });
    if (group.length > 0) {
      html += `<div class="shop-cat-title">${cat.label}</div>`;
      html += group.map(renderShopRow).join("");
    }
  });

  if (doneItems.length > 0) {
    html += `<div class="shop-cat-title">✓ Lagt i kurven (${doneItems.length})</div>`;
    html += doneItems.map(renderShopRow).join("");
  }

  shopEl.innerHTML = html;
}

function renderRecipesList() {
  const container = document.getElementById("recipes-list");
  const filtered = state.recipes.filter((r) => {
    if (state.recipeFilter === "all") return true;
    const { total, knownCount } = getRecipeTotal(r.ingredients || []);
    return getPriceTier(total, knownCount).key === state.recipeFilter;
  });

  if (state.recipes.length === 0) {
    container.innerHTML = `<div class="empty-state">Ingen retter endnu. Tryk på "+ Ny ret" for at gemme jeres livretter og se prisklasser!</div>`;
    return;
  }

  if (filtered.length === 0) {
    container.innerHTML = `<div class="empty-state">Ingen retter i denne prisklasse endnu.</div>`;
    return;
  }

  container.innerHTML = filtered
    .map((r) => {
      const ings = r.ingredients || [];
      const { total, knownCount } = getRecipeTotal(ings);
      const tier = getPriceTier(total, knownCount);
      const ingPreview = ings.length
        ? ings.map((i) => (i.qty > 1 ? `${i.qty}x ${i.name}` : i.name)).join(", ")
        : "Ingen ingredienser endnu";

      return `
        <div class="task-card">
          <div class="task-top">
            <div>
              <p class="task-name">${escapeHtml(r.name)}</p>
              <div class="task-meta">
                <span class="tag ${tier.cls}">${tier.label}${knownCount > 0 ? ` · ca. ${formatKr(total)}` : ""}</span>
                ${r.tag ? `<span class="tag">${escapeHtml(r.tag)}</span>` : ""}
                <span class="tag">${ings.length} varer</span>
              </div>
              <div class="task-last-done">${escapeHtml(ingPreview)}</div>
              ${r.note ? `<div class="task-last-done">Note: ${escapeHtml(r.note)}</div>` : ""}
            </div>
          </div>
          <div class="task-actions">
            <button class="btn btn-primary btn-sm" style="flex:1" data-list-action="shop-recipe" data-id="${r.id}">
              Til indkøb
            </button>
            <button class="btn btn-ghost btn-sm" data-list-action="edit-recipe" data-id="${r.id}">
              Rediger
            </button>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderProductsList() {
  const container = document.getElementById("products-list");
  const q = normalizeName(state.productSearch);
  const filtered = q
    ? state.products.filter((p) => normalizeName(p.name).includes(q))
    : state.products;

  if (state.products.length === 0) {
    container.innerHTML = `<div class="empty-state">Varedatabasen er tom. Tilføj jeres faste varer og ca.-priser ovenfor – så regner appen priserne ud automatisk.</div>`;
    return;
  }

  if (filtered.length === 0) {
    container.innerHTML = `<div class="empty-state">Ingen varer matcher "${escapeHtml(state.productSearch)}".</div>`;
    return;
  }

  container.innerHTML = filtered
    .map(
      (p) => `
      <div class="check-item">
        <div class="check-body">
          <div class="check-title">${escapeHtml(p.name)}</div>
          <div class="task-meta">
            <span class="tag">${escapeHtml(getCategoryLabel(p.category || "andet"))}</span>
          </div>
        </div>
        <span class="badge">${formatKr(p.price)}</span>
        <button class="btn btn-ghost btn-sm" data-list-action="edit-product" data-id="${p.id}">Ret</button>
      </div>
    `
    )
    .join("");
}

function renderProjectsList() {
  const projEl = document.getElementById("projects-list");
  const clearProjBtn = document.getElementById("btn-clear-projects");
  const hasDoneProj = state.projects.some((i) => i.done);
  clearProjBtn.classList.toggle("hidden", !hasDoneProj);

  if (state.projects.length === 0) {
    projEl.innerHTML = `<div class="empty-state">Ingen projekter endnu. Tilføj ting der skal ordnes på et tidspunkt (f.eks. skuret).</div>`;
    return;
  }

  projEl.innerHTML = state.projects
    .map((item) => {
      const owner = item.owner || "shared";
      return `
        <div class="check-item ${getOwnerAccentClass(owner)} ${item.done ? "done" : ""}">
          <button class="check-box" data-list-action="toggle-proj" data-id="${item.id}">
            ${item.done ? "✓" : ""}
          </button>
          <div class="check-body">
            <div class="check-title">${escapeHtml(item.text)}</div>
            <div class="task-meta">
              <span class="tag ${getOwnerTagClass(owner)}">${escapeHtml(getSimpleOwnerLabel(owner))}</span>
            </div>
          </div>
          <button class="icon-delete" title="Slet" data-list-action="del-proj" data-id="${item.id}">✕</button>
        </div>
      `;
    })
    .join("");
}

function renderTasksTab() {
  const seedBanner = document.getElementById("seed-banner");
  const listEl = document.getElementById("all-tasks-list");

  seedBanner.classList.toggle("hidden", state.tasks.length > 0);

  if (state.tasks.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Ingen opgaver endnu. Tryk på "+ Ny opgave" eller indlæs standardopgaverne ovenfor.</div>`;
    return;
  }

  listEl.innerHTML = state.tasks
    .map((t) => {
      const accentCls = getOwnerAccentClass(t.owner, t.owner === "alternate" ? null : t.nextTurn);
      const tagCls = getOwnerTagClass(t.owner, t.owner === "alternate" ? (t.nextTurn || "me") : null);
      return `
        <div class="task-card ${accentCls}">
          <div class="task-top">
            <div>
              <p class="task-name">${escapeHtml(t.name)}</p>
              <div class="task-meta">
                <span class="tag ${tagCls}">${escapeHtml(getOwnerLabel(t))}</span>
                <span class="tag">Hver ${t.intervalDays}. dag</span>
                <span class="tag">${t.weight} pt</span>
                <span class="tag">Næste: ${escapeHtml(formatDanishDate(t.dueDate, false))}</span>
              </div>
              ${renderLastDoneLine(t)}
            </div>
            <button class="btn btn-ghost btn-sm" data-action="edit" data-id="${t.id}">Rediger</button>
          </div>
        </div>
      `;
    })
    .join("");
}

function syncSettingsInputs() {
  document.getElementById("setting-device-role").value = state.deviceRole;
  document.getElementById("setting-theme").value = state.theme;
  document.getElementById("setting-accent").value = state.accent;
  document.getElementById("setting-name-me").value = state.settings.nameMe;
  document.getElementById("setting-name-partner").value = state.settings.namePartner;
  document.getElementById("setting-limit-normal").value = state.settings.limitNormal;
  document.getElementById("setting-limit-busy").value = state.settings.limitBusy;

  const roleSelect = document.getElementById("setting-device-role");
  roleSelect.options[0].text = state.settings.nameMe;
  roleSelect.options[1].text = state.settings.namePartner;

  const ownerSelect = document.getElementById("task-owner");
  ownerSelect.options[0].text = state.settings.nameMe;
  ownerSelect.options[1].text = state.settings.namePartner;

  const projOwnerSelect = document.getElementById("project-owner");
  projOwnerSelect.options[1].text = state.settings.nameMe;
  projOwnerSelect.options[2].text = state.settings.namePartner;
}

// --- NAVIGATION ---
document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    state.activeTab = tab;
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
    document.getElementById(`view-${tab}`).classList.remove("hidden");
    renderHeader();
  });
});

document.querySelectorAll(".subtab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sub = btn.dataset.subtab;
    state.activeSubtab = sub;
    document.querySelectorAll(".subtab-btn").forEach((b) => b.classList.toggle("active", b === btn));
    ["shopping", "meals", "products", "projects"].forEach((key) => {
      document.getElementById(`subview-${key}`).classList.toggle("hidden", sub !== key);
    });
  });
});

document.getElementById("header-profile-badge")?.addEventListener("click", () => {
  state.deviceRole = getOtherRole(state.deviceRole);
  localStorage.setItem("pligt_role", state.deviceRole);
  renderAll();
});

// --- LUK MODALER VED KLIK UDENFOR ELLER ESC ---
document.querySelectorAll(".modal").forEach((modal) => {
  modal.addEventListener("click", (e) => {
    if (e.target === modal) {
      modal.classList.add("hidden");
      if (modal.id === "modal-postpone") state.postponeTaskId = null;
    }
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
    state.postponeTaskId = null;
  }
});

// --- CHANGELOG MODAL ---
const modalChangelog = document.getElementById("modal-changelog");
document.getElementById("btn-open-changelog")?.addEventListener("click", () => {
  modalChangelog.classList.remove("hidden");
});
document.getElementById("btn-close-changelog")?.addEventListener("click", () => {
  modalChangelog.classList.add("hidden");
});

// --- TOAST ---
function showToast(text, undoData = null) {
  const toast = document.getElementById("toast");
  const undoBtn = document.getElementById("toast-undo");
  document.getElementById("toast-text").textContent = text;
  state.lastUndo = undoData;
  undoBtn.classList.toggle("hidden", !undoData);
  toast.classList.remove("hidden");

  clearTimeout(state.undoTimer);
  state.undoTimer = setTimeout(() => {
    toast.classList.add("hidden");
    state.lastUndo = null;
  }, undoData ? 5500 : 3200);
}

document.getElementById("toast-undo")?.addEventListener("click", async () => {
  if (!state.lastUndo) return;
  const { taskId } = state.lastUndo;
  clearTimeout(state.undoTimer);
  document.getElementById("toast").classList.add("hidden");
  state.lastUndo = null;
  await undoCompletedTask(taskId);
});

// --- VAREDATABASE ---
async function upsertProduct(name, price, category = "andet") {
  const cleanName = name.trim();
  const parsed = parsePrice(price);
  if (!cleanName || parsed === null) return;

  const existing = findProductByName(cleanName);
  if (existing) {
    await updateDoc(doc(db, "products", existing.id), {
      price: parsed,
      category: category || existing.category || "andet",
      updatedAt: Date.now()
    });
  } else {
    await addDoc(collection(db, "products"), {
      name: cleanName,
      price: parsed,
      category: category || "andet",
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
  }
}

document.getElementById("product-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const nameInput = document.getElementById("product-name-input");
  const priceInput = document.getElementById("product-price-input");
  const catInput = document.getElementById("product-category-input");
  const name = nameInput.value.trim();
  const price = parsePrice(priceInput.value);
  const category = catInput ? catInput.value : "andet";
  if (!name || price === null) return;

  nameInput.value = "";
  priceInput.value = "";
  await upsertProduct(name, price, category);
  showToast(`"${name}" gemt (${formatKr(price)})`);
});

document.getElementById("btn-toggle-bulk")?.addEventListener("click", () => {
  document.getElementById("bulk-product-box").classList.toggle("hidden");
});

document.getElementById("btn-bulk-import")?.addEventListener("click", async () => {
  const textarea = document.getElementById("bulk-product-text");
  const lines = textarea.value.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return;

  const batch = writeBatch(db);
  let count = 0;

  lines.forEach((line) => {
    const match = line.match(/^(.*?)\s+(\d+(?:[.,]\d{1,2})?)\s*(?:kr\.?)?$/i);
    if (!match) return;
    const name = match[1].replace(/[-–:]+$/, "").trim();
    const price = parsePrice(match[2]);
    if (!name || price === null) return;

    const existing = findProductByName(name);
    if (existing) {
      batch.update(doc(db, "products", existing.id), { price, updatedAt: Date.now() });
    } else {
      const ref = doc(collection(db, "products"));
      batch.set(ref, { name, price, category: "andet", createdAt: Date.now(), updatedAt: Date.now() });
    }
    count++;
  });

  if (count === 0) {
    alert("Kunne ikke finde varer + priser. Skriv f.eks.:\nMælk 14\nPasta 12");
    return;
  }

  await batch.commit();
  textarea.value = "";
  document.getElementById("bulk-product-box").classList.add("hidden");
  showToast(`${count} ${count === 1 ? "vare" : "varer"} gemt i Varedatabasen!`);
});

document.getElementById("product-search")?.addEventListener("input", (e) => {
  state.productSearch = e.target.value;
  renderProductsList();
});

const modalProduct = document.getElementById("modal-product");

function openProductModal(id) {
  const prod = state.products.find((p) => p.id === id);
  if (!prod) return;
  document.getElementById("edit-product-id").value = prod.id;
  document.getElementById("edit-product-name").value = prod.name;
  document.getElementById("edit-product-price").value = prod.price;
  const catEl = document.getElementById("edit-product-category");
  if (catEl) catEl.value = prod.category || "andet";
  modalProduct.classList.remove("hidden");
}

document.getElementById("btn-close-product-modal")?.addEventListener("click", () => {
  modalProduct.classList.add("hidden");
});

document.getElementById("product-edit-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("edit-product-id").value;
  const name = document.getElementById("edit-product-name").value.trim();
  const price = parsePrice(document.getElementById("edit-product-price").value);
  const category = document.getElementById("edit-product-category")?.value || "andet";
  if (!id || !name || price === null) return;
  await updateDoc(doc(db, "products", id), { name, price, category, updatedAt: Date.now() });
  modalProduct.classList.add("hidden");
  showToast("Vare opdateret!");
});

document.getElementById("btn-delete-product")?.addEventListener("click", async () => {
  const id = document.getElementById("edit-product-id").value;
  if (!id || !confirm("Slet denne vare fra Varedatabasen?")) return;
  await deleteDoc(doc(db, "products", id));
  modalProduct.classList.add("hidden");
});

// --- MAD-IDÉBANK ---
document.getElementById("recipe-filters")?.addEventListener("click", (e) => {
  const btn = e.target.closest(".filter-btn");
  if (!btn) return;
  state.recipeFilter = btn.dataset.tier;
  document.querySelectorAll("#recipe-filters .filter-btn").forEach((b) => {
    b.classList.toggle("active", b === btn);
  });
  renderRecipesList();
});

const modalRecipe = document.getElementById("modal-recipe");
const btnDeleteRecipe = document.getElementById("btn-delete-recipe");
const ingNameInput = document.getElementById("ing-name");
const ingQtyInput = document.getElementById("ing-qty");
const ingPriceInput = document.getElementById("ing-price");

ingNameInput?.addEventListener("input", () => {
  const prod = findProductByName(ingNameInput.value);
  if (prod) ingPriceInput.value = prod.price;
});

function renderDraftIngredients() {
  const listEl = document.getElementById("recipe-ing-list");
  const totalEl = document.getElementById("recipe-draft-total");

  if (state.draftIngredients.length === 0) {
    listEl.innerHTML = `<div class="small muted">Ingen ingredienser tilføjet endnu.</div>`;
    totalEl.textContent = "0 kr.";
    return;
  }

  listEl.innerHTML = state.draftIngredients
    .map((ing, idx) => {
      const linePrice = getIngredientPrice(ing);
      const label = ing.qty > 1 ? `${ing.qty}x ${ing.name}` : ing.name;
      return `
        <div class="ing-row">
          <span>${escapeHtml(label)}</span>
          <div class="row-between">
            <span class="price-pill">${linePrice !== null ? formatKr(linePrice) : "–"}</span>
            <button type="button" class="icon-delete" data-remove-ing="${idx}">✕</button>
          </div>
        </div>
      `;
    })
    .join("");

  const { total, knownCount } = getRecipeTotal(state.draftIngredients);
  const tier = getPriceTier(total, knownCount);
  totalEl.textContent = knownCount > 0 ? `ca. ${formatKr(total)} (${tier.label})` : "Ingen pris";
}

function openRecipeModal(id = null) {
  const recipe = id ? state.recipes.find((r) => r.id === id) : null;
  document.getElementById("modal-recipe-title").textContent = recipe ? "Rediger ret" : "Ny ret";
  document.getElementById("recipe-id").value = recipe ? recipe.id : "";
  document.getElementById("recipe-name").value = recipe ? recipe.name : "";
  document.getElementById("recipe-tag").value = recipe ? recipe.tag || "" : "";
  document.getElementById("recipe-note").value = recipe ? recipe.note || "" : "";

  state.draftIngredients = recipe
    ? (recipe.ingredients || []).map((i) => ({
        name: i.name,
        qty: Number(i.qty) || 1,
        price: parsePrice(i.price)
      }))
    : [];

  ingNameInput.value = "";
  ingQtyInput.value = "1";
  ingPriceInput.value = "";
  btnDeleteRecipe.classList.toggle("hidden", !recipe);
  renderDraftIngredients();
  modalRecipe.classList.remove("hidden");
}

document.getElementById("btn-new-recipe")?.addEventListener("click", () => openRecipeModal(null));
document.getElementById("btn-close-recipe-modal")?.addEventListener("click", () => {
  modalRecipe.classList.add("hidden");
});

document.getElementById("btn-add-ing")?.addEventListener("click", () => {
  const name = ingNameInput.value.trim();
  if (!name) return;
  const qty = Math.max(1, Number(ingQtyInput.value) || 1);
  const price = parsePrice(ingPriceInput.value);

  state.draftIngredients.push({ name, qty, price });
  ingNameInput.value = "";
  ingQtyInput.value = "1";
  ingPriceInput.value = "";
  ingNameInput.focus();
  renderDraftIngredients();
});

document.getElementById("recipe-ing-list")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-remove-ing]");
  if (!btn) return;
  state.draftIngredients.splice(Number(btn.dataset.removeIng), 1);
  renderDraftIngredients();
});

document.getElementById("recipe-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("recipe-id").value;
  const name = document.getElementById("recipe-name").value.trim();
  const tag = document.getElementById("recipe-tag").value.trim();
  const note = document.getElementById("recipe-note").value.trim();
  if (!name) return;

  const pendingIng = ingNameInput.value.trim();
  if (pendingIng) {
    state.draftIngredients.push({
      name: pendingIng,
      qty: Math.max(1, Number(ingQtyInput.value) || 1),
      price: parsePrice(ingPriceInput.value)
    });
  }

  const batch = writeBatch(db);
  let hasProductChanges = false;
  const seen = new Set();

  state.draftIngredients.forEach((ing) => {
    const key = normalizeName(ing.name);
    if (!key || seen.has(key) || ing.price === null) return;
    seen.add(key);
    const existing = findProductByName(ing.name);
    if (existing) {
      if (Number(existing.price) !== ing.price) {
        batch.update(doc(db, "products", existing.id), { price: ing.price, updatedAt: Date.now() });
        hasProductChanges = true;
      }
    } else {
      const ref = doc(collection(db, "products"));
      batch.set(ref, {
        name: ing.name.trim(),
        price: ing.price,
        category: "andet",
        createdAt: Date.now(),
        updatedAt: Date.now()
      });
      hasProductChanges = true;
    }
  });

  if (hasProductChanges) await batch.commit();

  const payload = {
    name,
    tag,
    note,
    ingredients: state.draftIngredients.map((i) => ({
      name: i.name.trim(),
      qty: Number(i.qty) || 1,
      price: i.price
    }))
  };

  if (id) {
    await updateDoc(doc(db, "recipes", id), payload);
  } else {
    await addDoc(collection(db, "recipes"), { ...payload, createdAt: Date.now() });
  }

  modalRecipe.classList.add("hidden");
  showToast(`Retten "${name}" gemt!`);
});

btnDeleteRecipe?.addEventListener("click", async () => {
  const id = document.getElementById("recipe-id").value;
  if (!id || !confirm("Er du sikker på, at du vil slette denne ret?")) return;
  await deleteDoc(doc(db, "recipes", id));
  modalRecipe.classList.add("hidden");
});

const modalRecipeShop = document.getElementById("modal-recipe-shop");

function openRecipeShopModal(recipeId) {
  const recipe = state.recipes.find((r) => r.id === recipeId);
  if (!recipe) return;
  state.shopRecipeId = recipeId;

  document.getElementById("recipe-shop-title").textContent = `Indkøb til ${recipe.name}`;
  const listEl = document.getElementById("recipe-shop-list");
  const ings = recipe.ingredients || [];

  if (ings.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Denne ret har ingen ingredienser endnu. Tryk Rediger for at tilføje dem.</div>`;
  } else {
    listEl.innerHTML = ings
      .map((ing, idx) => {
        const linePrice = getIngredientPrice(ing);
        const label = ing.qty > 1 ? `${ing.qty}x ${ing.name}` : ing.name;
        return `
          <label class="check-item" style="cursor:pointer; margin:0;">
            <input type="checkbox" class="recipe-shop-cb" data-idx="${idx}" checked style="width:20px; height:20px; flex:0 0 20px;">
            <div class="check-body">
              <div class="check-title">${escapeHtml(label)}</div>
            </div>
            ${linePrice !== null ? `<span class="price-pill">${formatKr(linePrice)}</span>` : ""}
          </label>
        `;
      })
      .join("");
  }

  modalRecipeShop.classList.remove("hidden");
}

document.getElementById("btn-close-recipe-shop")?.addEventListener("click", () => {
  modalRecipeShop.classList.add("hidden");
  state.shopRecipeId = null;
});

async function addOrIncrementShopItem(text, qty = 1, extra = {}) {
  const clean = text.trim();
  if (!clean) return;
  const existing = state.shopping.find(
    (i) => !i.done && normalizeName(i.text) === normalizeName(clean)
  );
  if (existing) {
    await updateDoc(doc(db, "shopping", existing.id), {
      qty: (Number(existing.qty) || 1) + qty
    });
  } else {
    await addDoc(collection(db, "shopping"), {
      text: clean,
      qty,
      done: false,
      addedBy: state.deviceRole,
      createdAt: Date.now(),
      ...extra
    });
  }
}

document.getElementById("btn-confirm-recipe-shop")?.addEventListener("click", async () => {
  const recipe = state.recipes.find((r) => r.id === state.shopRecipeId);
  if (!recipe) return;

  const checked = Array.from(document.querySelectorAll(".recipe-shop-cb:checked"));
  if (!checked.length) {
    modalRecipeShop.classList.add("hidden");
    return;
  }

  for (const cb of checked) {
    const ing = recipe.ingredients[Number(cb.dataset.idx)];
    if (!ing) continue;
    await addOrIncrementShopItem(ing.name, Number(ing.qty) || 1, {
      price: ing.price ?? null,
      fromRecipe: recipe.name
    });
  }

  modalRecipeShop.classList.add("hidden");
  state.shopRecipeId = null;
  showToast(`${checked.length} varer lagt på indkøbslisten!`);
});

// --- FÆLLES LISTER: INDKØB & PROJEKTER ---
document.getElementById("shopping-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("shopping-input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  await addOrIncrementShopItem(text, 1);
});

document.getElementById("project-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("project-input");
  const text = input.value.trim();
  const owner = document.getElementById("project-owner").value;
  if (!text) return;
  input.value = "";
  await addDoc(collection(db, "projects"), {
    text,
    owner,
    done: false,
    createdAt: Date.now()
  });
});

document.getElementById("view-lists")?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-list-action]");
  if (!btn) return;
  const { listAction, id } = btn.dataset;

  if (listAction === "toggle-shop") {
    const item = state.shopping.find((i) => i.id === id);
    if (item) {
      haptic(15);
      await updateDoc(doc(db, "shopping", id), { done: !item.done });
    }
  } else if (listAction === "inc-shop") {
    const item = state.shopping.find((i) => i.id === id);
    if (item) await updateDoc(doc(db, "shopping", id), { qty: (Number(item.qty) || 1) + 1 });
  } else if (listAction === "dec-shop") {
    const item = state.shopping.find((i) => i.id === id);
    if (item) {
      const next = Math.max(1, (Number(item.qty) || 1) - 1);
      await updateDoc(doc(db, "shopping", id), { qty: next });
    }
  } else if (listAction === "del-shop") {
    await deleteDoc(doc(db, "shopping", id));
  } else if (listAction === "toggle-proj") {
    const item = state.projects.find((i) => i.id === id);
    if (item) await updateDoc(doc(db, "projects", id), { done: !item.done });
  } else if (listAction === "del-proj") {
    await deleteDoc(doc(db, "projects", id));
  } else if (listAction === "edit-product") {
    openProductModal(id);
  } else if (listAction === "edit-recipe") {
    openRecipeModal(id);
  } else if (listAction === "shop-recipe") {
    openRecipeShopModal(id);
  }
});

document.getElementById("btn-clear-shopping")?.addEventListener("click", async () => {
  const doneItems = state.shopping.filter((i) => i.done);
  if (!doneItems.length) return;
  const batch = writeBatch(db);
  doneItems.forEach((i) => batch.delete(doc(db, "shopping", i.id)));
  await batch.commit();
});

document.getElementById("btn-clear-projects")?.addEventListener("click", async () => {
  const doneItems = state.projects.filter((i) => i.done);
  if (!doneItems.length) return;
  const batch = writeBatch(db);
  doneItems.forEach((i) => batch.delete(doc(db, "projects", i.id)));
  await batch.commit();
});

// --- DAGENS STATUS ---
document.getElementById("today-status-pills")?.addEventListener("click", async (e) => {
  const btn = e.target.closest(".pill-btn");
  if (!btn) return;
  await setDoc(
    doc(db, "days", todayStr()),
    { [state.deviceRole]: btn.dataset.status },
    { merge: true }
  );
});

// --- UDFØR OPGAVE & PERMANENT FORTRYD ---
async function completeTask(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;

  const today = todayStr();
  const nextDue = addDays(today, Number(task.intervalDays) || 1);
  const updates = {
    dueDate: nextDue,
    lastDoneDate: today,
    lastDoneBy: state.deviceRole,
    postponeCount: 0,
    prevDueDate: task.dueDate,
    prevLastDoneDate: task.lastDoneDate || null,
    prevLastDoneBy: task.lastDoneBy || null,
    prevNextTurn: task.nextTurn || "me",
    prevPostponeCount: task.postponeCount || 0
  };

  if (task.owner === "alternate") {
    updates.nextTurn = getOtherRole(state.deviceRole);
  }

  await updateDoc(doc(db, "tasks", taskId), updates);
  haptic(20);
  showToast(`"${task.name}" udført!`, { taskId });
}

async function undoCompletedTask(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;

  const updates = {
    dueDate: task.prevDueDate || todayStr(),
    lastDoneDate: task.prevLastDoneDate || null,
    lastDoneBy: task.prevLastDoneBy || null,
    nextTurn: task.prevNextTurn || task.nextTurn || "me",
    postponeCount: task.prevPostponeCount || 0,
    prevDueDate: null,
    prevLastDoneDate: null,
    prevLastDoneBy: null
  };

  await updateDoc(doc(db, "tasks", taskId), updates);
  showToast(`"${task.name}" sat tilbage på i dag`);
}

// --- SMART UDSKYDELSE ---
const modalPostpone = document.getElementById("modal-postpone");
const postponeDateInput = document.getElementById("postpone-target-date");

function findBestPostponeDate(task, role) {
  const today = todayStr();
  const weight = Number(task.weight) || 1;
  for (let i = 1; i <= 7; i++) {
    const candidate = addDays(today, i);
    const status = getDayStatus(candidate, role);
    if (status === "away") continue;
    const limit = getDayLimit(candidate, role);
    const load = getDayLoad(candidate, role, task.id);
    if (load + weight <= limit) {
      return { date: candidate, foundFree: true };
    }
  }
  return { date: addDays(today, 1), foundFree: false };
}

function openPostponeModal(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  state.postponeTaskId = taskId;

  const tomorrow = addDays(todayStr(), 1);
  const suggestion = findBestPostponeDate(task, state.deviceRole);
  postponeDateInput.min = tomorrow;
  postponeDateInput.value = suggestion.date;

  const suggEl = document.getElementById("postpone-suggestion");
  if (suggestion.foundFree) {
    suggEl.textContent = `Smart forslag: ${formatDanishDate(suggestion.date, true)} er første dag med plads i kalenderen.`;
  } else {
    suggEl.textContent = "Ingen ledige dage inden for de næste 7 dage – alle dage er fyldt op eller markeret 'Ikke hjemme'.";
  }
  suggEl.classList.remove("hidden");

  updatePostponeAnalysis();
  modalPostpone.classList.remove("hidden");
}

function updatePostponeAnalysis() {
  const task = state.tasks.find((t) => t.id === state.postponeTaskId);
  if (!task) return;

  const role = state.deviceRole;
  const today = todayStr();
  const targetDate = postponeDateInput.value || addDays(today, 1);

  const todayStatus = getDayStatus(today, role);
  const targetStatus = getDayStatus(targetDate, role);
  const targetLimit = getDayLimit(targetDate, role);
  const targetTasks = getTasksForDate(targetDate, role, task.id);
  const currentLoad = targetTasks.reduce((s, t) => s + (Number(t.weight) || 1), 0);
  const projectedLoad = currentLoad + (Number(task.weight) || 1);
  const targetNote = state.days[targetDate]?.note || "";

  const streakEl = document.getElementById("postpone-streak-warning");
  const count = Number(task.postponeCount) || 0;
  if (count >= 1) {
    streakEl.textContent = `Heads up: Du har allerede udskudt "${task.name}" ${count} ${count === 1 ? "gang" : "gange"} i træk.`;
    streakEl.classList.remove("hidden");
  } else {
    streakEl.classList.add("hidden");
  }

  const titleEl = document.getElementById("postpone-title");
  const msgEl = document.getElementById("postpone-message");
  const detailsEl = document.getElementById("postpone-details");
  const btnToday = document.getElementById("btn-postpone-do-today");
  const btnConfirm = document.getElementById("btn-postpone-confirm");

  const niceTarget = formatDanishDate(targetDate, true);
  const existingNames = targetTasks.length
    ? targetTasks.map((t) => `${t.name} (${t.weight} pt)`).join(", ")
    : "Ingen planlagte opgaver endnu";

  let detailHtml = `<strong>${escapeHtml(niceTarget)}</strong> (${getStatusLabel(targetStatus)})<br>`;
  detailHtml += `Belastning med denne opgave: <strong>${projectedLoad} / ${targetLimit} point</strong><br>`;
  detailHtml += `<span class="small muted">Allerede på dagen: ${escapeHtml(existingNames)}</span>`;
  if (targetNote) detailHtml += `<br><span class="small muted">Note: "${escapeHtml(targetNote)}"</span>`;
  detailsEl.innerHTML = detailHtml;

  if (todayStatus === "away") {
    titleEl.textContent = "Ryk opgave";
    msgEl.textContent =
      targetStatus === "away"
        ? `Du er ikke hjemme i dag, så den skal rykkes – men du er også markeret som 'Ikke hjemme' ${niceTarget}. Vælg evt. en anden dato.`
        : `Du er markeret som 'Ikke hjemme' i dag, så det giver god mening at flytte "${task.name}".`;
    btnToday.textContent = "Annuller";
    btnConfirm.textContent = "Flyt opgave";
  } else if (targetStatus === "away") {
    titleEl.textContent = "Du er ikke hjemme den dag!";
    msgEl.textContent = `Du har markeret ${niceTarget} som 'Ikke hjemme'. Vælg en anden dag, eller få "${task.name}" klaret i dag.`;
    btnToday.textContent = "Okay, jeg klarer den i dag";
    btnConfirm.textContent = "Udskyd alligevel";
  } else if (projectedLoad > targetLimit) {
    titleEl.textContent = "Det bliver for presset!";
    msgEl.textContent = `Rykker du "${task.name}" (+${task.weight} pt) til ${niceTarget}, rammer du ${projectedLoad} ud af maks ${targetLimit} point. Bid i det sure æble og klar den i dag, så den ikke hober sig op.`;
    btnToday.textContent = "Okay, jeg klarer den i dag";
    btnConfirm.textContent = "Udskyd alligevel";
  } else {
    titleEl.textContent = "Udskyd opgave?";
    msgEl.textContent = `Der er plads ${niceTarget} (${projectedLoad}/${targetLimit} point), men "${task.name}" er hurtigst ude af verden, hvis du bare tager den i dag.`;
    btnToday.textContent = "Jeg tager den i dag";
    btnConfirm.textContent = `Ryk til ${formatDanishDate(targetDate, false)}`;
  }
}

postponeDateInput?.addEventListener("change", updatePostponeAnalysis);

document.getElementById("btn-postpone-do-today")?.addEventListener("click", () => {
  modalPostpone.classList.add("hidden");
  state.postponeTaskId = null;
});

document.getElementById("btn-postpone-confirm")?.addEventListener("click", async () => {
  if (!state.postponeTaskId) return;
  const targetDate = postponeDateInput.value;
  if (!targetDate) return;
  const task = state.tasks.find((t) => t.id === state.postponeTaskId);
  const nextCount = (Number(task?.postponeCount) || 0) + 1;
  await updateDoc(doc(db, "tasks", state.postponeTaskId), {
    dueDate: targetDate,
    postponeCount: nextCount
  });
  modalPostpone.classList.add("hidden");
  state.postponeTaskId = null;
});

// --- KLIK-HÅNDTERING PÅ OPGAVEKORT & KLARET I DAG ---
document.querySelector(".content")?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const { action, id } = btn.dataset;
  if (action === "complete") completeTask(id);
  if (action === "postpone") openPostponeModal(id);
  if (action === "edit") openTaskModal(id);
  if (action === "undo-done") undoCompletedTask(id);
});

// --- OPRET / REDIGER OPGAVE MODAL ---
const modalTask = document.getElementById("modal-task");
const taskForm = document.getElementById("task-form");
const btnDeleteTask = document.getElementById("btn-delete-task");

function openTaskModal(taskId = null) {
  const task = taskId ? state.tasks.find((t) => t.id === taskId) : null;
  document.getElementById("modal-task-title").textContent = task ? "Rediger opgave" : "Ny opgave";
  document.getElementById("task-id").value = task ? task.id : "";
  document.getElementById("task-name").value = task ? task.name : "";
  document.getElementById("task-owner").value = task ? task.owner : state.deviceRole;
  document.getElementById("task-interval").value = task ? task.intervalDays : 2;
  document.getElementById("task-weight").value = task ? task.weight : 2;
  document.getElementById("task-due").value = task ? task.dueDate : todayStr();
  btnDeleteTask.classList.toggle("hidden", !task);
  modalTask.classList.remove("hidden");
}

document.getElementById("btn-new-task")?.addEventListener("click", () => openTaskModal(null));
document.getElementById("btn-close-task-modal")?.addEventListener("click", () => {
  modalTask.classList.add("hidden");
});

taskForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("task-id").value;
  const data = {
    name: document.getElementById("task-name").value.trim(),
    owner: document.getElementById("task-owner").value,
    intervalDays: Math.max(1, Number(document.getElementById("task-interval").value) || 1),
    weight: Number(document.getElementById("task-weight").value) || 1,
    dueDate: document.getElementById("task-due").value
  };

  if (id) {
    await updateDoc(doc(db, "tasks", id), data);
  } else {
    await addDoc(collection(db, "tasks"), {
      ...data,
      nextTurn: "me",
      lastDoneDate: null,
      lastDoneBy: null,
      postponeCount: 0,
      createdAt: Date.now()
    });
  }
  modalTask.classList.add("hidden");
});

btnDeleteTask?.addEventListener("click", async () => {
  const id = document.getElementById("task-id").value;
  if (!id || !confirm("Er du sikker på, at du vil slette denne opgave?")) return;
  await deleteDoc(doc(db, "tasks", id));
  modalTask.classList.add("hidden");
});

// --- STANDARDOPGAVER ---
document.getElementById("btn-seed-tasks")?.addEventListener("click", async () => {
  const today = todayStr();
  const defaults = [
    { name: "Oprydning (hurtig runde)", owner: "me", intervalDays: 2, weight: 1, dueDate: today },
    { name: "Støvsugning", owner: "me", intervalDays: 3, weight: 2, dueDate: today },
    { name: "Tørre/vaske overflader", owner: "me", intervalDays: 4, weight: 2, dueDate: addDays(today, 1) },
    { name: "Opvask (i hånden)", owner: "shared", intervalDays: 1, weight: 2, dueDate: today }
  ];

  const batch = writeBatch(db);
  defaults.forEach((item) => {
    const ref = doc(collection(db, "tasks"));
    batch.set(ref, {
      ...item,
      nextTurn: "me",
      lastDoneDate: null,
      lastDoneBy: null,
      postponeCount: 0,
      createdAt: Date.now()
    });
  });
  await batch.commit();
});

// --- UGEPLAN: REDIGER DAG MODAL ---
const modalDay = document.getElementById("modal-day");

document.getElementById("week-list")?.addEventListener("click", (e) => {
  const card = e.target.closest(".day-card");
  if (!card) return;
  const dateStr = card.dataset.date;
  const data = state.days[dateStr] || {};

  document.getElementById("modal-day-title").textContent = formatDanishDate(dateStr, true);
  document.getElementById("day-date-input").value = dateStr;
  document.getElementById("day-label-me").textContent = `${state.settings.nameMe}s status`;
  document.getElementById("day-label-partner").textContent = `${state.settings.namePartner}s status`;
  document.getElementById("day-status-me").value = data.me || "normal";
  document.getElementById("day-status-partner").value = data.partner || "normal";
  document.getElementById("day-note").value = data.note || "";

  const previewEl = document.getElementById("day-tasks-preview");
  if (previewEl) {
    const today = todayStr();
    const dayTasks = state.tasks.filter((t) =>
      dateStr === today ? t.dueDate <= today : t.dueDate === dateStr
    );
    if (dayTasks.length === 0) {
      previewEl.innerHTML = `<span class="small muted">Ingen faste pligter planlagt denne dag.</span>`;
    } else {
      previewEl.innerHTML =
        `<strong>Planlagte pligter (${dayTasks.length}):</strong><br>` +
        dayTasks
          .map(
            (t) =>
              `<span class="small">• ${escapeHtml(t.name)} (${escapeHtml(getOwnerLabel(t))}, ${t.weight} pt)</span>`
          )
          .join("<br>");
    }
  }

  modalDay.classList.remove("hidden");
});

document.getElementById("btn-close-day-modal")?.addEventListener("click", () => {
  modalDay.classList.add("hidden");
});

document.getElementById("day-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const dateStr = document.getElementById("day-date-input").value;
  await setDoc(
    doc(db, "days", dateStr),
    {
      me: document.getElementById("day-status-me").value,
      partner: document.getElementById("day-status-partner").value,
      note: document.getElementById("day-note").value.trim()
    },
    { merge: true }
  );
  modalDay.classList.add("hidden");
});

// --- INDSTILLINGER ---
document.getElementById("setting-device-role")?.addEventListener("change", (e) => {
  state.deviceRole = e.target.value;
  localStorage.setItem("pligt_role", state.deviceRole);
  renderAll();
});

document.getElementById("setting-theme")?.addEventListener("change", (e) => {
  state.theme = e.target.value;
  localStorage.setItem("pligt_theme", state.theme);
  applyTheme();
});

document.getElementById("setting-accent")?.addEventListener("change", (e) => {
  state.accent = e.target.value;
  localStorage.setItem("pligt_accent", state.accent);
  applyAccent();
});

document.getElementById("btn-save-settings")?.addEventListener("click", async () => {
  const newSettings = {
    nameMe: document.getElementById("setting-name-me").value.trim() || "Noah",
    namePartner: document.getElementById("setting-name-partner").value.trim() || "Sofie",
    limitNormal: Math.max(1, Number(document.getElementById("setting-limit-normal").value) || 5),
    limitBusy: Math.max(0, Number(document.getElementById("setting-limit-busy").value) || 2)
  };
  await setDoc(doc(db, "meta", "settings"), newSettings, { merge: true });
  showToast("Indstillinger gemt!");
});

// --- KATTE-TJEK (V4) ---
const CAT_ITEMS = [
  { key: "water", label: "💧 Vand" },
  { key: "food", label: "🍗 Mad" },
  { key: "litter", label: "🧹 Kattebakke" },
  { key: "brush", label: "🪮 Rede pels" }
];

function renderCatCheck() {
  const card = document.getElementById("cat-check-card");
  const grid = document.getElementById("cat-check-grid");
  const countEl = document.getElementById("cat-check-count");
  if (!card || !grid || !countEl) return;

  const catData = state.days[todayStr()]?.cat || {};
  let doneCount = 0;

  grid.innerHTML = CAT_ITEMS.map((item) => {
    const entry = catData[item.key];
    if (entry) doneCount++;
    const cls = entry ? (entry.by === "partner" ? "done-partner" : "done-me") : "";
    const meta = entry
      ? `✓ ${escapeHtml(entry.time)} · ${escapeHtml(getRoleName(entry.by))}`
      : "Mangler";
    return `
      <button type="button" class="cat-btn ${cls}" data-cat-key="${item.key}">
        <span class="cat-btn-title">${item.label}</span>
        <span class="cat-btn-meta">${meta}</span>
      </button>
    `;
  }).join("");

  const allDone = doneCount === CAT_ITEMS.length;
  countEl.textContent = allDone ? "Klaret (4/4)" : `${doneCount} / ${CAT_ITEMS.length}`;
  countEl.className = `badge ${allDone ? "ok" : ""}`;
  card.classList.toggle("is-complete", allDone);

  const shouldCollapse = state.catCollapsed !== null ? state.catCollapsed : allDone;
  card.classList.toggle("is-collapsed", shouldCollapse);
}

document.getElementById("cat-check-header")?.addEventListener("click", () => {
  const card = document.getElementById("cat-check-card");
  if (!card) return;
  state.catCollapsed = !card.classList.contains("is-collapsed");
  card.classList.toggle("is-collapsed", state.catCollapsed);
});

document.getElementById("cat-check-grid")?.addEventListener("click", async (e) => {
  const btn = e.target.closest(".cat-btn");
  if (!btn) return;
  const key = btn.dataset.catKey;
  const today = todayStr();
  const existing = state.days[today]?.cat?.[key];
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

  haptic(15);
  state.catCollapsed = null;
  await setDoc(
    doc(db, "days", today),
    { cat: { [key]: existing ? null : { by: state.deviceRole, time } } },
    { merge: true }
  );
});
