import { auth, db } from "./firebase-config.js";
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
  settings: {
    nameMe: "Mig",
    namePartner: "Kæresten",
    limitNormal: 5,
    limitBusy: 2
  },
  deviceRole: localStorage.getItem("pligt_role") || "me",
  theme: localStorage.getItem("pligt_theme") || "system",
  activeTab: "today",
  activeSubtab: "shopping",
  postponeTaskId: null,
  lastUndo: null,
  undoTimer: null,
  unsubscribers: []
};

// --- DATO-HJÆLPERE ---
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

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// --- TEMA & PWA ---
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

mediaDark.addEventListener("change", () => {
  if (state.theme === "system") applyTheme();
});
applyTheme();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

// --- LOGIK FOR OPGAVER & BELASTNING ---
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

function getOwnerLabel(task) {
  if (task.owner === "me") return state.settings.nameMe;
  if (task.owner === "partner") return state.settings.namePartner;
  if (task.owner === "shared") return "Fælles";
  if (task.owner === "alternate") {
    const turn = task.nextTurn || "me";
    return `Skifte-tur (${getRoleName(turn)}s tur)`;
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

loginForm.addEventListener("submit", async (e) => {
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

document.getElementById("btn-logout").addEventListener("click", () => {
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
  });

  const unsubProjects = onSnapshot(collection(db, "projects"), (snap) => {
    state.projects = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => Number(!!a.done) - Number(!!b.done) || (b.createdAt || 0) - (a.createdAt || 0));
    renderLists();
  });

  const unsubSettings = onSnapshot(doc(db, "meta", "settings"), (snap) => {
    if (snap.exists()) {
      state.settings = { ...state.settings, ...snap.data() };
    }
    syncSettingsInputs();
    renderAll();
  });

  state.unsubscribers.push(unsubTasks, unsubDays, unsubShopping, unsubProjects, unsubSettings);
}

// --- RENDERING ---
function renderAll() {
  renderHeader();
  renderToday();
  renderWeek();
  renderLists();
  renderTasksTab();
  syncSettingsInputs();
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
  document.getElementById("header-profile-badge").textContent = getRoleName(state.deviceRole);
}

function renderToday() {
  const today = todayStr();
  const role = state.deviceRole;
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
}

function renderTodayTaskCard(task, isOther) {
  const today = todayStr();
  const overdueDays = daysBetween(task.dueDate, today);
  const overdueBadge =
    overdueDays > 0
      ? `<span class="tag overdue-tag">${overdueDays} ${overdueDays === 1 ? "dag" : "dage"} forsinket</span>`
      : "";

  return `
    <div class="task-card ${overdueDays > 0 ? "overdue" : ""}">
      <div class="task-top">
        <div>
          <p class="task-name">${escapeHtml(task.name)}</p>
          <div class="task-meta">
            <span class="tag">${escapeHtml(getOwnerLabel(task))}</span>
            <span class="tag">${task.weight} pt</span>
            <span class="tag">Hver ${task.intervalDays}. dag</span>
            ${overdueBadge}
          </div>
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
  // Indkøb & Noter
  const shopEl = document.getElementById("shopping-list");
  const clearShopBtn = document.getElementById("btn-clear-shopping");
  const hasDoneShop = state.shopping.some((i) => i.done);
  clearShopBtn.classList.toggle("hidden", !hasDoneShop);

  if (state.shopping.length === 0) {
    shopEl.innerHTML = `<div class="empty-state">Listen er tom. Skriv ting I mangler her – så glemmer I det ikke i butikken.</div>`;
  } else {
    shopEl.innerHTML = state.shopping
      .map(
        (item) => `
        <div class="check-item ${item.done ? "done" : ""}">
          <button class="check-box" data-list-action="toggle-shop" data-id="${item.id}">
            ${item.done ? "✓" : ""}
          </button>
          <div class="check-body">
            <div class="check-title">${escapeHtml(item.text)}</div>
            ${item.addedBy ? `<div class="small muted">Tilføjet af ${escapeHtml(getRoleName(item.addedBy))}</div>` : ""}
          </div>
          <button class="icon-delete" title="Slet" data-list-action="del-shop" data-id="${item.id}">✕</button>
        </div>
      `
      )
      .join("");
  }

  // Projekter (Engangsopgaver)
  const projEl = document.getElementById("projects-list");
  const clearProjBtn = document.getElementById("btn-clear-projects");
  const hasDoneProj = state.projects.some((i) => i.done);
  clearProjBtn.classList.toggle("hidden", !hasDoneProj);

  if (state.projects.length === 0) {
    projEl.innerHTML = `<div class="empty-state">Ingen projekter endnu. Tilføj ting der skal ordnes på et tidspunkt (f.eks. skuret).</div>`;
  } else {
    projEl.innerHTML = state.projects
      .map(
        (item) => `
        <div class="check-item ${item.done ? "done" : ""}">
          <button class="check-box" data-list-action="toggle-proj" data-id="${item.id}">
            ${item.done ? "✓" : ""}
          </button>
          <div class="check-body">
            <div class="check-title">${escapeHtml(item.text)}</div>
            <div class="task-meta">
              <span class="tag">${escapeHtml(getSimpleOwnerLabel(item.owner))}</span>
            </div>
          </div>
          <button class="icon-delete" title="Slet" data-list-action="del-proj" data-id="${item.id}">✕</button>
        </div>
      `
      )
      .join("");
  }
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
    .map(
      (t) => `
      <div class="task-card">
        <div class="task-top">
          <div>
            <p class="task-name">${escapeHtml(t.name)}</p>
            <div class="task-meta">
              <span class="tag">${escapeHtml(getOwnerLabel(t))}</span>
              <span class="tag">Hver ${t.intervalDays}. dag</span>
              <span class="tag">${t.weight} pt</span>
              <span class="tag">Næste: ${escapeHtml(formatDanishDate(t.dueDate, false))}</span>
            </div>
          </div>
          <button class="btn btn-ghost btn-sm" data-action="edit" data-id="${t.id}">Rediger</button>
        </div>
      </div>
    `
    )
    .join("");
}

function syncSettingsInputs() {
  document.getElementById("setting-device-role").value = state.deviceRole;
  document.getElementById("setting-theme").value = state.theme;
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
    document.getElementById("subview-shopping").classList.toggle("hidden", sub !== "shopping");
    document.getElementById("subview-projects").classList.toggle("hidden", sub !== "projects");
  });
});

document.getElementById("header-profile-badge").addEventListener("click", () => {
  state.deviceRole = getOtherRole(state.deviceRole);
  localStorage.setItem("pligt_role", state.deviceRole);
  renderAll();
});

// --- FÆLLES LISTER: HANDLINGER ---
document.getElementById("shopping-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("shopping-input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  await addDoc(collection(db, "shopping"), {
    text,
    done: false,
    addedBy: state.deviceRole,
    createdAt: Date.now()
  });
});

document.getElementById("project-form").addEventListener("submit", async (e) => {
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

document.getElementById("view-lists").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-list-action]");
  if (!btn) return;
  const { listAction, id } = btn.dataset;

  if (listAction === "toggle-shop") {
    const item = state.shopping.find((i) => i.id === id);
    if (item) await updateDoc(doc(db, "shopping", id), { done: !item.done });
  } else if (listAction === "del-shop") {
    await deleteDoc(doc(db, "shopping", id));
  } else if (listAction === "toggle-proj") {
    const item = state.projects.find((i) => i.id === id);
    if (item) await updateDoc(doc(db, "projects", id), { done: !item.done });
  } else if (listAction === "del-proj") {
    await deleteDoc(doc(db, "projects", id));
  }
});

document.getElementById("btn-clear-shopping").addEventListener("click", async () => {
  const doneItems = state.shopping.filter((i) => i.done);
  if (!doneItems.length) return;
  const batch = writeBatch(db);
  doneItems.forEach((i) => batch.delete(doc(db, "shopping", i.id)));
  await batch.commit();
});

document.getElementById("btn-clear-projects").addEventListener("click", async () => {
  const doneItems = state.projects.filter((i) => i.done);
  if (!doneItems.length) return;
  const batch = writeBatch(db);
  doneItems.forEach((i) => batch.delete(doc(db, "projects", i.id)));
  await batch.commit();
});

// --- DAGENS STATUS (HURTIGSKIFT PÅ FORSIDEN) ---
document.getElementById("today-status-pills").addEventListener("click", async (e) => {
  const btn = e.target.closest(".pill-btn");
  if (!btn) return;
  const newStatus = btn.dataset.status;
  await setDoc(
    doc(db, "days", todayStr()),
    { [state.deviceRole]: newStatus },
    { merge: true }
  );
});

// --- UDFØR OPGAVE + FORTRYD ---
async function completeTask(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;

  const snapshot = {
    dueDate: task.dueDate,
    lastDoneDate: task.lastDoneDate || null,
    lastDoneBy: task.lastDoneBy || null,
    nextTurn: task.nextTurn || "me"
  };

  const today = todayStr();
  const nextDue = addDays(today, Number(task.intervalDays) || 1);
  const updates = {
    dueDate: nextDue,
    lastDoneDate: today,
    lastDoneBy: state.deviceRole
  };

  if (task.owner === "alternate") {
    updates.nextTurn = getOtherRole(state.deviceRole);
  }

  await updateDoc(doc(db, "tasks", taskId), updates);
  showUndoToast(`"${task.name}" udført!`, taskId, snapshot);
}

function showUndoToast(text, taskId, snapshot) {
  const toast = document.getElementById("toast");
  document.getElementById("toast-text").textContent = text;
  state.lastUndo = { taskId, snapshot };
  toast.classList.remove("hidden");

  clearTimeout(state.undoTimer);
  state.undoTimer = setTimeout(() => {
    toast.classList.add("hidden");
    state.lastUndo = null;
  }, 5500);
}

document.getElementById("toast-undo").addEventListener("click", async () => {
  if (!state.lastUndo) return;
  const { taskId, snapshot } = state.lastUndo;
  clearTimeout(state.undoTimer);
  document.getElementById("toast").classList.add("hidden");
  state.lastUndo = null;
  await updateDoc(doc(db, "tasks", taskId), snapshot);
});

// --- SMART UDSKYDELSE ---
const modalPostpone = document.getElementById("modal-postpone");
const postponeDateInput = document.getElementById("postpone-target-date");

function openPostponeModal(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  state.postponeTaskId = taskId;

  const tomorrow = addDays(todayStr(), 1);
  postponeDateInput.min = tomorrow;
  postponeDateInput.value = tomorrow;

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
  if (targetNote) {
    detailHtml += `<br><span class="small muted">Note: "${escapeHtml(targetNote)}"</span>`;
  }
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

postponeDateInput.addEventListener("change", updatePostponeAnalysis);

document.getElementById("btn-postpone-do-today").addEventListener("click", () => {
  modalPostpone.classList.add("hidden");
  state.postponeTaskId = null;
});

document.getElementById("btn-postpone-confirm").addEventListener("click", async () => {
  if (!state.postponeTaskId) return;
  const targetDate = postponeDateInput.value;
  if (!targetDate) return;
  await updateDoc(doc(db, "tasks", state.postponeTaskId), { dueDate: targetDate });
  modalPostpone.classList.add("hidden");
  state.postponeTaskId = null;
});

// --- KLIK-HÅNDTERING PÅ OPGAVEKORT ---
document.querySelector(".content").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const { action, id } = btn.dataset;
  if (action === "complete") completeTask(id);
  if (action === "postpone") openPostponeModal(id);
  if (action === "edit") openTaskModal(id);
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

document.getElementById("btn-new-task").addEventListener("click", () => openTaskModal(null));
document.getElementById("btn-close-task-modal").addEventListener("click", () => {
  modalTask.classList.add("hidden");
});

taskForm.addEventListener("submit", async (e) => {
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
      createdAt: Date.now()
    });
  }
  modalTask.classList.add("hidden");
});

btnDeleteTask.addEventListener("click", async () => {
  const id = document.getElementById("task-id").value;
  if (!id) return;
  if (!confirm("Er du sikker på, at du vil slette denne opgave?")) return;
  await deleteDoc(doc(db, "tasks", id));
  modalTask.classList.add("hidden");
});

// --- STANDARDOPGAVER (1-VÆRELSES) ---
document.getElementById("btn-seed-tasks").addEventListener("click", async () => {
  const today = todayStr();
  const defaults = [
    { name: "Oprydning (hurtig runde)", owner: "me", intervalDays: 2, weight: 1, dueDate: today },
    { name: "Støvsugning", owner: "me", intervalDays: 3, weight: 2, dueDate: today },
    { name: "Tørre/vaske overflader", owner: "me", intervalDays: 4, weight: 2, dueDate: addDays(today, 1) },
    { name: "Opvask (i hånden)", owner: "shared", intervalDays: 1, weight: 2, dueDate: today },
    { name: "Rede katten", owner: "alternate", intervalDays: 2, weight: 1, dueDate: today }
  ];

  const batch = writeBatch(db);
  defaults.forEach((item) => {
    const ref = doc(collection(db, "tasks"));
    batch.set(ref, {
      ...item,
      nextTurn: "me",
      lastDoneDate: null,
      lastDoneBy: null,
      createdAt: Date.now()
    });
  });
  await batch.commit();
});

// --- UGEPLAN: REDIGER DAG MODAL ---
const modalDay = document.getElementById("modal-day");

document.getElementById("week-list").addEventListener("click", (e) => {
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
  modalDay.classList.remove("hidden");
});

document.getElementById("btn-close-day-modal").addEventListener("click", () => {
  modalDay.classList.add("hidden");
});

document.getElementById("day-form").addEventListener("submit", async (e) => {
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
document.getElementById("setting-device-role").addEventListener("change", (e) => {
  state.deviceRole = e.target.value;
  localStorage.setItem("pligt_role", state.deviceRole);
  renderAll();
});

document.getElementById("setting-theme").addEventListener("change", (e) => {
  state.theme = e.target.value;
  localStorage.setItem("pligt_theme", state.theme);
  applyTheme();
});

document.getElementById("btn-save-settings").addEventListener("click", async () => {
  const newSettings = {
    nameMe: document.getElementById("setting-name-me").value.trim() || "Mig",
    namePartner: document.getElementById("setting-name-partner").value.trim() || "Kæresten",
    limitNormal: Math.max(1, Number(document.getElementById("setting-limit-normal").value) || 5),
    limitBusy: Math.max(0, Number(document.getElementById("setting-limit-busy").value) || 2)
  };
  await setDoc(doc(db, "meta", "settings"), newSettings, { merge: true });
  alert("Indstillinger gemt!");
});
