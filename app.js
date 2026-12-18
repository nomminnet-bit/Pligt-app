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

media
