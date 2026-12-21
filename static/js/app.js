/* =========================================================
   DASHBOARD PENGATURAN SOSIAL MEDIA STASIUN GEOFISIKA SAUMLAKI
   FRONTEND CONTROLLER (V15 - INSTAGRAM EDITION)
   ========================================================= */

const MONTH_NAMES = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember"
];

const DAY_NAMES = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

const SORT_LABELS = {
  time: { desc: "Waktu: Terbaru", asc: "Waktu: Terlama" },
  engagement_rate: { desc: "ER: Terbanyak", asc: "ER: Tersedikit" },
  views: { desc: "Views: Terbanyak", asc: "Views: Tersedikit" },
  interactions: { desc: "Interaksi: Terbanyak", asc: "Interaksi: Tersedikit" },
  likes: { desc: "Like: Terbanyak", asc: "Like: Tersedikit" },
  comments: { desc: "Komen: Terbanyak", asc: "Komen: Tersedikit" },
  saves: { desc: "Save: Terbanyak", asc: "Save: Tersedikit" },
  shares: { desc: "Share: Terbanyak", asc: "Share: Tersedikit" }
};

const state = {
  currentView: "calendar",
  activePlatform: "instagram",
  calYear: 2026,
  calMonth: 11,
  lastWITDateSeen: "",
  posts: [],
  markers: {},
  config: {
    api_username: "",
    ig_user_id: "",
    api_key: "",
    ig_display_handle: "stageof.saumlaki",
    followers_count: 0,
    default_folder: "",
    api_valid: null,
    last_checked: "",
    last_synced: ""
  },
  sampleMediaDir: "",
  // Editor state
  editingPostId: null,
  selectedDate: "",
  isReadOnlyDate: false,
  primaryType: "feed",        // 'feed' (Feed/Carousel) or 'story'
  feedLabelMode: "Feed",
  aspectRatio: "4:5",
  alsoToStory: false,
  previewTab: "feed",
  folderFiles: [],
  resolvedFolder: "",
  selectedMedia: [],
  storyMedia: [],
  activeRemoteMediaUrl: "",
  carouselIdx: 0,
  // Insight state

  insightPeriod: "30d",
  insightPosts: [],
  insightFollowers: 0,
  insightSortBy: "time",
  insightSortDir: "desc",
  insightPage: 1,
  insightPageSize: 10,
  insightShowAll: false
};

// ================= WIT TIMEZONE & AUTO DAILY SYNC =================
function getWITParts(dateObj = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jayapura",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hour12: false
  });
  const parts = {};
  fmt.formatToParts(dateObj).forEach(p => { parts[p.type] = p.value; });
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    dayIdx: weekdayMap[parts.weekday] ?? 0,
    isoDate: `${parts.year}-${parts.month}-${parts.day}`,
    hhmm: `${hour}:${parts.minute}`,
    hhmmss: `${hour}:${parts.minute}:${parts.second}`
  };
}

function getTodayWIT() {
  return getWITParts().isoDate;
}

function getTomorrowWIT() {
  const d = new Date(Date.now() + 86400000);
  return getWITParts(d).isoDate;
}

function isVerifiedUploaded(post) {
  return Boolean(post && post.status === "uploaded" && (post.ig_media_id || post.synced_live));
}

function isSchedulePassedWIT(dateStr, timeStr) {
  const now = getWITParts();
  if (dateStr < now.isoDate) return true;
  if (dateStr > now.isoDate) return false;
  return (timeStr || "00:00") <= now.hhmm;
}

function startRetroWITClock() {
  const el = document.getElementById("retro-wit-clock");
  const tick = () => {
    const p = getWITParts();
    el.textContent = `${DAY_NAMES[p.dayIdx]} ${p.day} ${MONTH_NAMES[p.month - 1]} ${p.year}  ${p.hhmmss} WIT`;

    // Detect WIT day rollover (00:00 WIT) -> auto-sync insights
    if (state.lastWITDateSeen && state.lastWITDateSeen !== p.isoDate) {
      state.lastWITDateSeen = p.isoDate;
      runAutoSyncIfNeeded(true);
    } else if (!state.lastWITDateSeen) {
      state.lastWITDateSeen = p.isoDate;
    }
  };
  tick();
  setInterval(tick, 1000);
}

async function runAutoSyncIfNeeded(forceDaily = false) {
  const today = getTodayWIT();

  // Auto-sync Instagram if valid & not yet synced today (or forced on day change)
  const igLastDate = (state.config.last_synced || "").slice(0, 10);
  if (state.config.api_valid && state.config.api_key && (forceDaily || igLastDate !== today)) {
    try {
      const res = await fetch("/api/insights/sync", { method: "POST" });
      const d = await res.json();
      if (d.ok) {
        await loadConfig();
        await loadPosts();
        if (state.currentView === "calendar") renderCalendar();
        if (state.currentView === "insight") loadInsights();
        showToast("Auto-sync Instagram selesai.", "success");
      }
    } catch (_) {}
  }

}

// ================= FLUID GLIDER ENGINE =================
function positionGlider(containerId, gliderId, spanAll = false) {
  const container = document.getElementById(containerId);
  const glider = document.getElementById(gliderId);
  if (!container || !glider) return;

  if (spanAll) {
    const pad = 3;
    const w = Math.max(0, container.clientWidth - pad * 2);
    glider.style.width = `${w}px`;
    glider.style.transform = `translateX(0px)`;
    glider.style.opacity = w > 0 ? "1" : "0";
    return;
  }

  const activeBtn = container.querySelector("button.active:not([style*='display: none'])");
  if (!activeBtn) {
    glider.style.opacity = "0";
    return;
  }
  const offsetLeft = activeBtn.offsetLeft - 3;
  glider.style.width = `${activeBtn.offsetWidth}px`;
  glider.style.transform = `translateX(${Math.max(0, offsetLeft)}px)`;
  glider.style.opacity = "1";
}

function syncAllGliders() {
  positionGlider("seg-content-type", "glider-content-type", state.primaryType === "feed" && state.alsoToStory);
  positionGlider("seg-aspect-ratio", "glider-aspect-ratio", false);
  positionGlider("preview-tab-switch", "glider-preview-tab", false);
  positionGlider("seg-insight-period", "glider-insight-period", false);
}

window.addEventListener("resize", () => requestAnimationFrame(syncAllGliders));

document.addEventListener("click", (e) => {
  const menu = document.getElementById("insight-filter-menu");
  const btn = document.getElementById("btn-insight-filter");
  if (menu && btn && !menu.contains(e.target) && !btn.contains(e.target)) {
    menu.style.display = "none";
    btn.classList.remove("active");
  }
  const ctx = document.getElementById("cal-ctx-popover");
  if (ctx && ctx.style.display === "block" && !ctx.contains(e.target)) {
    closeCalContextPopover();
  }
  const locWrap = document.querySelector(".location-input-wrap");
  const locDrop = document.getElementById("location-dropdown");
  if (locDrop && locWrap && !locWrap.contains(e.target)) {
    locDrop.style.display = "none";
  }
  const envWrap = document.querySelector(".env-status-wrap");
  const envPop = document.getElementById("env-check-popover");
  if (envPop && envWrap && !envWrap.contains(e.target)) {
    envPop.style.display = "none";
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeCalContextPopover();
});

// ================= INIT =================
document.addEventListener("DOMContentLoaded", async () => {
  initTheme();
  startRetroWITClock();

  const nowWIT = getWITParts();
  state.calYear = nowWIT.year;
  state.calMonth = nowWIT.month - 1;

  await loadConfig();
  await loadPosts();
  await loadMarkers();
  renderCalendar();

  // Trigger silent auto-sync on app open if not yet synced today (WIT)
  setTimeout(() => runAutoSyncIfNeeded(false), 1200);
});

// ================= THEME =================
function initTheme() {
  const saved = localStorage.getItem("bmkg_ig_theme") || "light";
  const savedStyle = localStorage.getItem("bmkg_ig_ui_style") || "default";
  const savedOp = Number(localStorage.getItem("bmkg_ig_lg_opacity") || 35);
  const savedPal = localStorage.getItem("bmkg_ig_palette") || "default";
  applyTheme(saved);
  applyLiquidGlassOpacity(savedOp);
  applyColorPalette(savedPal, false);
  applyUiStyle(savedStyle);
}

let themeTimer = null;
function toggleTheme() {
  const root = document.documentElement;
  const current = root.getAttribute("data-theme") || "light";
  const next = current === "light" ? "dark" : "light";
  localStorage.setItem("bmkg_ig_theme", next);

  root.classList.add("theme-transitioning");
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      applyTheme(next);
    });
  });

  if (themeTimer) clearTimeout(themeTimer);
  themeTimer = setTimeout(() => {
    root.classList.remove("theme-transitioning");
  }, 1050);
}

function updateDynamicFavicon(theme) {
  if (window.HAS_CUSTOM_LOGO) return;
  const mode = theme === "dark" ? "dark" : "light";
  const ts = "v3_" + mode;
  const ico = document.getElementById("dyn-favicon-ico");
  const png = document.getElementById("dyn-favicon-png");
  const svg = document.getElementById("dyn-favicon-svg");
  if (ico) ico.href = `/static/favicon-${mode}.ico?${ts}`;
  if (png) png.href = `/static/icon-${mode}-32.png?${ts}`;
  if (svg) svg.href = `/static/favicon-${mode}.svg?${ts}`;
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const metaTc = document.getElementById("meta-theme-color");
  if (metaTc) metaTc.setAttribute("content", theme === "dark" ? "#0a0a0a" : "#0284c7");
  updateDynamicFavicon(theme);
  const moon = document.getElementById("icon-moon");
  const sun = document.getElementById("icon-sun");
  if (theme === "dark") {
    moon.style.display = "none";
    sun.style.display = "block";
  } else {
    moon.style.display = "block";
    sun.style.display = "none";
  }
}

// ================= NAVIGATION =================
function openPlatformCalendar(platform = "instagram") {
  state.activePlatform = "instagram";
  updateNavHighlight("calendar");
  if (state.currentView === "calendar") {
    renderCalendar();
  } else {
    switchView("calendar");
  }
}

function updateNavHighlight(viewName) {
  const isCalOrEd = viewName === "calendar" || viewName === "editor";
  document.getElementById("nav-instagram").classList.toggle("active", isCalOrEd);
  document.getElementById("nav-config").classList.toggle("active", viewName === "config");
  document.getElementById("nav-insight").classList.toggle("active", viewName === "insight");
}

function switchView(viewName) {
  if (state.currentView === viewName) return;

  const currentEl = document.getElementById(`view-${state.currentView}`);
  const nextEl = document.getElementById(`view-${viewName}`);
  updateNavHighlight(viewName);

  const activateNext = () => {
    document.querySelectorAll(".view").forEach(v => {
      v.classList.remove("active", "fade-out");
      v.style.display = "none";
      v.style.opacity = "";
      v.style.transform = "";
    });
    state.currentView = viewName;

    if (viewName === "calendar") {
      renderCalendar();
    } else if (viewName === "config") {
      populateConfigForm();
    } else if (viewName === "insight") {
      loadInsights();
    }

    nextEl.style.display = "block";
    void nextEl.offsetWidth;
    requestAnimationFrame(() => {
      nextEl.classList.add("active");
      setTimeout(syncAllGliders, 60);
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  if (currentEl) {
    currentEl.classList.remove("active");
    currentEl.classList.add("fade-out");
    setTimeout(activateNext, 260);
  } else {
    activateNext();
  }
}

// ================= DATA LOADING =================
async function loadConfig() {
  try {
    const res = await fetch("/api/config");
    const data = await res.json();
    if (data.ok) {
      state.config = data.config;
      state.sampleMediaDir = data.sample_media_dir || "";
      if (typeof state.config.liquid_glass_opacity === "number") {
        applyLiquidGlassOpacity(state.config.liquid_glass_opacity);
        localStorage.setItem("bmkg_ig_lg_opacity", String(state.config.liquid_glass_opacity));
      }
      if (state.config.ui_style) {
        applyUiStyle(state.config.ui_style);
        localStorage.setItem("bmkg_ig_ui_style", state.config.ui_style);
      }
      if (state.config.color_palette) {
        applyColorPalette(state.config.color_palette, false);
        localStorage.setItem("bmkg_ig_palette", state.config.color_palette);
      }
      updateSidebarApiStatus();
    }
  } catch (err) {
    console.error("Gagal memuat config:", err);
  }
}

async function loadPosts() {
  try {
    const res = await fetch("/api/posts");
    const data = await res.json();
    if (data.ok) {
      state.posts = data.posts || [];
      const igCount = state.posts.filter(p => (p.platform || "instagram") === "instagram").length;
      document.getElementById("badge-ig-count").textContent = igCount;
    }
  } catch (err) {
    console.error("Gagal memuat posts:", err);
  }
}

function updateSidebarApiStatus() {
  const dot = document.getElementById("sidebar-api-dot");
  const text = document.getElementById("sidebar-api-text");
  dot.className = "status-dot";
  const igOk = state.config.api_valid === true;
  if (igOk) {
    dot.classList.add("dot-valid");
    text.textContent = "API Valid & Aktif";
  } else if (state.config.api_valid === false) {
    dot.classList.add("dot-invalid");
    text.textContent = "API Tidak Valid";
  } else {
    dot.classList.add("dot-muted");
    text.textContent = "Belum dicek";
  }
}

// ================= CALENDAR =================
function changeMonth(delta) {
  state.calMonth += delta;
  if (state.calMonth < 0) { state.calMonth = 11; state.calYear--; }
  else if (state.calMonth > 11) { state.calMonth = 0; state.calYear++; }
  renderCalendar(delta > 0 ? "next" : "prev");
}

function goToday() {
  const nowWIT = getWITParts();
  state.calYear = nowWIT.year;
  state.calMonth = nowWIT.month - 1;
  renderCalendar();
}

function getPlatformPosts() {
  return state.posts.filter(p => (p.platform || "instagram") === state.activePlatform);
}

function renderCalendar(slideDir = null) {
  const year = state.calYear;
  const month = state.calMonth;
  document.getElementById("cal-month-title").textContent = `${MONTH_NAMES[month]} ${year}`;

  const platPosts = getPlatformPosts();
  const prefix = `${year}-${String(month + 1).padStart(2, "0")}`;
  const monthPosts = platPosts.filter(p => (p.date || "").startsWith(prefix));
  document.getElementById("stat-month-total").textContent = monthPosts.length;
  document.getElementById("stat-scheduled").textContent = monthPosts.filter(p => !isVerifiedUploaded(p)).length;
  document.getElementById("stat-uploaded").textContent = monthPosts.filter(p => isVerifiedUploaded(p)).length;

  const grid = document.getElementById("calendar-grid");
  grid.classList.remove("anim-slide-next", "anim-slide-prev");
  if (slideDir === "next" || slideDir === "prev") {
    void grid.offsetWidth;
    grid.classList.add(slideDir === "next" ? "anim-slide-next" : "anim-slide-prev");
  }
  grid.innerHTML = "";

  const firstDay = new Date(year, month, 1);
  let startOffset = firstDay.getDay() - 1;
  if (startOffset < 0) startOffset = 6;

  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();
  const todayISO = getTodayWIT();

  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  for (let i = 0; i < totalCells; i++) {
    let cellYear = year, cellMonth = month, dayNum = 0, isOther = false;
    if (i < startOffset) {
      isOther = true;
      dayNum = prevMonthDays - startOffset + i + 1;
      cellMonth = month - 1;
      if (cellMonth < 0) { cellMonth = 11; cellYear--; }
    } else if (i >= startOffset + daysInMonth) {
      isOther = true;
      dayNum = i - (startOffset + daysInMonth) + 1;
      cellMonth = month + 1;
      if (cellMonth > 11) { cellMonth = 0; cellYear++; }
    } else {
      dayNum = i - startOffset + 1;
    }

    const iso = `${cellYear}-${String(cellMonth + 1).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
    const isPast = iso < todayISO;
    const dayPosts = platPosts
      .filter(p => p.date === iso)
      .sort((a, b) => (a.time || "").localeCompare(b.time || ""));

    const cell = document.createElement("div");
    cell.className = "cal-cell" + (isOther ? " other-month" : "") + (iso === todayISO ? " today" : "") + (isPast ? " past-date" : "");
    cell.onclick = () => openEditorForDate(iso);
    cell.oncontextmenu = (e) => openCalContextPopover(e, iso);

    const markerText = state.markers[iso] || "";
    const rightHeaderHtml = markerText
      ? `<span class="cal-marker-tag" title="${escapeHtml(markerText)}">${escapeHtml(markerText)}</span>`
      : `<span class="cal-add-hint">${isPast ? "Arsip" : "+ Atur"}</span>`;

    let eventsHtml = "";
    dayPosts.slice(0, 3).forEach(p => {
      const statusCls = isVerifiedUploaded(p) ? "uploaded" : "scheduled";
      const isStory = p.content_type === "story";
      const typeCls = (isStory || p.also_to_story) ? " story" : "";
      const tag = isStory ? "[Story]" : (p.also_to_story ? "[F+S]" : "[Feed]");
      eventsHtml += `<div class="cal-pill ${statusCls}${typeCls}" title="${escapeHtml(p.commemorating_day)} (${p.time} WIT)">${p.time} ${tag} ${escapeHtml(p.commemorating_day)}</div>`;
    });
    if (dayPosts.length > 3) {
      eventsHtml += `<div class="cal-pill more-pill">+${dayPosts.length - 3} lainnya</div>`;
    }

    cell.innerHTML = `
      <div class="cal-day-num">
        <span>${dayNum}</span>
        <div class="cal-day-right">${rightHeaderHtml}</div>
      </div>
      <div class="cal-events">${eventsHtml}</div>
    `;
    grid.appendChild(cell);
  }
}

// ================= EDITOR PER TANGGAL =================
function formatTanggalIndo(isoDate) {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return `${DAY_NAMES[d.getDay()]}, ${Number(parts[2])} ${MONTH_NAMES[d.getMonth()]} ${parts[0]}`;
}

function applyReadOnlyMode(isReadOnly, isUploadedLock = false) {
  const isPastDate = state.selectedDate < getTodayWIT();
  state.isReadOnlyDate = isPastDate;
  const banner = document.getElementById("archive-banner");
  const formCol = document.getElementById("editor-form-col");

  if (isUploadedLock && !isPastDate) {
    banner.style.display = "flex";
    banner.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg><span><strong>Sudah Terunggah &amp; Sinkron:</strong> Konten ini sudah tampil di akun. Klik <strong>+ Tambah Post</strong> di kanan atas untuk membuat postingan baru pada tanggal ini.</span>`;
  } else if (isPastDate) {
    banner.style.display = "flex";
    banner.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg><span><strong>Mode Arsip (Hanya Baca):</strong> Tanggal ini sudah terlewat. Anda hanya dapat meninjau riwayat konten tanpa mengubah atau menambah postingan.</span>`;
  } else {
    banner.style.display = "none";
  }

  formCol.classList.toggle("is-readonly", isReadOnly);
  document.getElementById("btn-add-slot").style.display = isPastDate ? "none" : "inline-flex";
  document.getElementById("editor-actions").style.display = isReadOnly ? "none" : "flex";
  formCol.querySelectorAll("input, textarea, select, button").forEach(el => { el.disabled = isReadOnly; });
}

async function openEditorForDate(isoDate, postIdToLoad = null) {
  const isPast = isoDate < getTodayWIT();
  state.selectedDate = isoDate;
  document.getElementById("input-date").setAttribute("min", getTodayWIT());
  const markerLabel = state.markers[isoDate] ? ` (${state.markers[isoDate]})` : "";
  document.getElementById("editor-date-heading").textContent = `${formatTanggalIndo(isoDate)}${markerLabel}`;

  switchView("editor");
  applyReadOnlyMode(isPast);

  const datePosts = getPlatformPosts()
    .filter(p => p.date === isoDate)
    .sort((a, b) => (a.time || "").localeCompare(b.time || ""));

  if (postIdToLoad) {
    const found = datePosts.find(p => p.id === postIdToLoad);
    if (found) {
      renderDatePostsBar(datePosts, found.id);
      await loadPostIntoEditor(found);
      return;
    }
  } else if (datePosts.length > 0) {
    renderDatePostsBar(datePosts, datePosts[0].id);
    await loadPostIntoEditor(datePosts[0]);
    return;
  }

  renderDatePostsBar([], null);
  await resetEditorForCurrentDate();
}

function renderDatePostsBar(datePosts, activeId = null) {
  const bar = document.getElementById("date-posts-bar");
  bar.innerHTML = "";
  if (!datePosts.length) {
    bar.innerHTML = state.isReadOnlyDate
      ? `<span style="font-size:12.5px;color:var(--text-muted);font-weight:600;">Tidak ada riwayat postingan pada tanggal ini.</span>`
      : `<span style="font-size:12.5px;color:var(--text-muted);font-weight:600;">Slot Postingan: Post 1 (Baru)</span>`;
    return;
  }

  datePosts.forEach((p, idx) => {
    const chip = document.createElement("button");
    chip.type = "button";
    const isUp = isVerifiedUploaded(p);
    chip.className = "date-post-chip" + (isUp ? " is-uploaded" : "") + (p.id === activeId ? " active" : "");
    chip.innerHTML = `<span class="chip-status-dot ${isUp ? "uploaded" : ""}"></span><span>Post ${idx + 1} (${p.time} WIT): ${escapeHtml(p.commemorating_day)}</span>`;
    chip.onclick = async () => {
      renderDatePostsBar(datePosts, p.id);
      await loadPostIntoEditor(p);
    };
    bar.appendChild(chip);
  });

  if (activeId === null && !state.isReadOnlyDate) {
    const draftChip = document.createElement("span");
    draftChip.className = "date-post-chip active";
    draftChip.innerHTML = `<span class="chip-status-dot"></span><span>Post ${datePosts.length + 1} (Baru)</span>`;
    bar.appendChild(draftChip);
  }
}

async function resetEditorForCurrentDate() {
  applyReadOnlyMode(state.selectedDate < getTodayWIT(), false);
  state.editingPostId = null;
  state.selectedMedia = [];
  state.storyMedia = [];
  state.activeRemoteMediaUrl = "";
  state.carouselIdx = 0;
  state.alsoToStory = false;
  state.previewTab = "feed";

  const datePosts = getPlatformPosts().filter(p => p.date === state.selectedDate);
  renderDatePostsBar(datePosts, null);

  document.getElementById("input-commemorating").value = "";
  document.getElementById("err-commemorating").style.display = "none";
  document.getElementById("input-commemorating").classList.remove("input-invalid");
  document.getElementById("input-caption").value = "";
  document.getElementById("input-hashtags").value = "";
  document.getElementById("input-location").value = "";
  if (document.getElementById("input-location-id")) document.getElementById("input-location-id").value = "";
  const isFirstDeployEmpty = state.posts.length === 0 && !state.editingPostId;
  document.getElementById("input-date").value = isFirstDeployEmpty ? getTomorrowWIT() : state.selectedDate;
  document.getElementById("input-time").value = isFirstDeployEmpty ? "00:00" : suggestNextTime(datePosts);
  document.getElementById("toggle-also-story").checked = false;
  document.getElementById("input-story-caption").value = "";
  document.getElementById("story-extra-panel").style.display = "none";
  document.getElementById("btn-delete-post").style.display = "none";
  document.getElementById("editor-live-insight-card").style.display = "none";

  setPrimaryType("feed", false);
  setAspectRatio("4:5", false);

  const defFolder = state.config.default_folder || state.sampleMediaDir || "";
  document.getElementById("input-folder-path").value = defFolder;
  if (defFolder && !state.isReadOnlyDate) {
    await scanFolder(true, false);
  } else {
    state.folderFiles = [];
    state.resolvedFolder = "";
    document.getElementById("media-grid").innerHTML = "";
    document.getElementById("story-media-grid").innerHTML = "";
  }

  updateDynamicTypeUI();
  onEditorChange();
  fetchHashtagRecommendations();
  setTimeout(() => {
    syncAllGliders();
    if (!state.isReadOnlyDate) document.getElementById("input-commemorating").focus();
  }, 240);
}

function suggestNextTime(datePosts) {
  const slots = ["08:00", "11:00", "14:00", "17:00", "19:30", "21:00"];
  return slots[datePosts.length % slots.length];
}

async function loadPostIntoEditor(post) {
  state.editingPostId = post.id;
  const alreadyLive = isVerifiedUploaded(post);
  applyReadOnlyMode(state.isReadOnlyDate || alreadyLive, alreadyLive);
  state.selectedMedia = [...(post.media_files || [])];
  state.storyMedia = [...(post.story_media_files || [])];
  state.activeRemoteMediaUrl = post.media_url || "";
  state.alsoToStory = Boolean(post.also_to_story);
  state.carouselIdx = 0;

  document.getElementById("input-commemorating").value = post.commemorating_day || "";
  document.getElementById("err-commemorating").style.display = "none";
  document.getElementById("input-commemorating").classList.remove("input-invalid");
  document.getElementById("input-caption").value = post.caption || "";
  document.getElementById("input-hashtags").value = post.hashtags || "";
  document.getElementById("input-location").value = post.location || "";
  if (document.getElementById("input-location-id")) document.getElementById("input-location-id").value = post.location_id || "";
  document.getElementById("input-date").value = post.date || state.selectedDate;
  document.getElementById("input-time").value = post.time || "09:00";
  document.getElementById("toggle-also-story").checked = state.alsoToStory;
  document.getElementById("input-story-caption").value = post.story_caption || "";
  document.getElementById("btn-delete-post").style.display = state.isReadOnlyDate ? "none" : "inline-flex";

  const isStoryOnly = post.content_type === "story";
  setPrimaryType(isStoryOnly ? "story" : "feed", false);
  setAspectRatio(isStoryOnly ? "9:16" : (post.aspect_ratio || "4:5"), false);

  const fp = post.folder_path || "";
  document.getElementById("input-folder-path").value = fp;
  if (fp) {
    await scanFolder(true, true);
  } else {
    state.folderFiles = [];
    state.resolvedFolder = "";
    document.getElementById("media-grid").innerHTML = "";
    document.getElementById("story-media-grid").innerHTML = "";
  }
  renderEditorLiveInsight(post);
  updateDynamicTypeUI();
  onEditorChange();
  fetchHashtagRecommendations();
  setTimeout(syncAllGliders, 60);
}

function renderEditorLiveInsight(post) {
  const card = document.getElementById("editor-live-insight-card");
  if (!isVerifiedUploaded(post) || !post.insights) {
    card.style.display = "none";
    card.innerHTML = "";
    return;
  }
  const ins = post.insights;
  const er = typeof ins.engagement_rate === "number" ? ins.engagement_rate : 0;
  const linkHtml = post.permalink
    ? `<a href="${escapeHtml(post.permalink)}" target="_blank" rel="noopener noreferrer" class="ext-link-btn" title="Buka Postingan Asli"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg></a>`
    : "";
  card.style.display = "block";
  card.innerHTML = `
    <div class="live-insight-mini-head">
      <span>Terunggah &amp; Sinkron (Instagram)</span>
      ${linkHtml}
    </div>
    <div class="live-insight-mini-grid">
      <div class="live-insight-mini-item"><span class="val" style="color:var(--views-green)">${(ins.views || 0).toLocaleString("id-ID")}</span><span class="lbl">Views</span></div>
      <div class="live-insight-mini-item"><span class="val">${(ins.likes || 0).toLocaleString("id-ID")}</span><span class="lbl">Like</span></div>
      <div class="live-insight-mini-item"><span class="val">${(ins.comments || 0).toLocaleString("id-ID")}</span><span class="lbl">Komen</span></div>
      <div class="live-insight-mini-item"><span class="val" style="color:var(--sky-600)">${er.toFixed(2)}%</span><span class="lbl">ER</span></div>
    </div>
  `;
}

// ================= TYPE & RATIO LOGIC (INSTAGRAM) =================
function setPrimaryType(type, triggerUpdate = true) {
  state.primaryType = type;

  const btn11 = document.getElementById("btn-ratio-1-1");
  const btn45 = document.getElementById("btn-ratio-4-5");
  const btn916 = document.getElementById("btn-ratio-9-16");
  if (type === "story") {
    btn11.style.display = "none";
    btn45.style.display = "none";
    btn916.style.display = "inline-block";
    setAspectRatio("9:16", false);
  } else {
    btn11.style.display = "inline-block";
    btn45.style.display = "inline-block";
    btn916.style.display = "inline-block";
    if (state.aspectRatio === "9:16") setAspectRatio("4:5", false);
  }

  if (type === "story") {
    state.alsoToStory = false;
    document.getElementById("toggle-also-story").checked = false;
    document.getElementById("story-toggle-container").style.display = "none";
    document.getElementById("story-extra-panel").style.display = "none";
    if (state.selectedMedia.length > 1) {
      state.selectedMedia = [state.selectedMedia[0]];
      state.carouselIdx = 0;
    }
    state.previewTab = "story";
  } else {
    document.getElementById("story-toggle-container").style.display = "block";
    state.previewTab = "feed";
  }

  updateDynamicTypeUI();
  renderMediaGrid();
  if (triggerUpdate) onEditorChange();
  requestAnimationFrame(syncAllGliders);
}

function onToggleAlsoStory() {
  state.alsoToStory = document.getElementById("toggle-also-story").checked;
  document.getElementById("story-extra-panel").style.display = state.alsoToStory ? "block" : "none";
  if (state.alsoToStory && !state.storyMedia.length && state.selectedMedia.length) {
    state.storyMedia = [state.selectedMedia[0]];
  }
  if (!state.alsoToStory) state.previewTab = "feed";
  updateDynamicTypeUI();
  renderStoryMediaGrid();
  onEditorChange();
  requestAnimationFrame(syncAllGliders);
}

function updateDynamicTypeUI() {
  const btnFeed = document.getElementById("btn-type-feed");
  const btnStory = document.getElementById("btn-type-story");
  const labelEl = document.getElementById("feed-dynamic-label");
  if (state.primaryType === "story") {
    btnFeed.classList.remove("active");
    btnStory.classList.add("active");
  } else {
    btnFeed.classList.add("active");
    btnStory.classList.toggle("active", state.alsoToStory);
  }

  const desiredLabel = (state.primaryType === "feed" && state.selectedMedia.length > 1) ? "Carousel" : "Feed";

  if (state.feedLabelMode !== desiredLabel) {
    state.feedLabelMode = desiredLabel;
    labelEl.classList.remove("anim-reveal");
    void labelEl.offsetWidth;
    labelEl.textContent = desiredLabel;
    labelEl.classList.add("anim-reveal");
  } else {
    labelEl.textContent = desiredLabel;
  }

  const tabSwitch = document.getElementById("preview-tab-switch");
  if (state.primaryType === "feed" && state.alsoToStory) {
    tabSwitch.style.display = "inline-flex";
    document.getElementById("ptab-feed").textContent = "Feed";
    document.getElementById("ptab-feed").classList.toggle("active", state.previewTab === "feed");
    document.getElementById("ptab-story").classList.toggle("active", state.previewTab === "story");
  } else {
    tabSwitch.style.display = "none";
  }

  document.getElementById("story-extra-panel").style.display =
    (state.primaryType === "feed" && state.alsoToStory) ? "block" : "none";

  requestAnimationFrame(syncAllGliders);
}

function setPreviewTab(tab) {
  state.previewTab = tab;
  updateDynamicTypeUI();
  onEditorChange();
  fetchHashtagRecommendations();
}

function setAspectRatio(ratio, triggerUpdate = true) {
  if (state.primaryType === "story" && ratio !== "9:16") ratio = "9:16";
  state.aspectRatio = ratio;
  document.querySelectorAll("#seg-aspect-ratio .seg-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.val === ratio);
  });
  if (triggerUpdate) onEditorChange();
  requestAnimationFrame(syncAllGliders);
}

// ================= FOLDER SCANNER =================
async function browseAndScanFolder() {
  if (state.isReadOnlyDate) return;
  const btn = document.getElementById("btn-browse-folder");
  const currentPath = document.getElementById("input-folder-path").value.trim();
  btn.disabled = true;
  try {
    const res = await fetch("/api/browse-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initial_dir: currentPath })
    });
    const data = await res.json();
    btn.disabled = false;
    if (data.ok && data.folder_path) {
      document.getElementById("input-folder-path").value = data.folder_path;
      await scanFolder(false, false);
    } else if (data.cancelled) {
      return;
    } else {
      triggerRemoteFolderUpload();
    }
  } catch (err) {
    btn.disabled = false;
    triggerRemoteFolderUpload();
  }
}

async function browseConfigFolder() {
  const currentPath = document.getElementById("cfg-default-folder").value.trim();
  try {
    const res = await fetch("/api/browse-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initial_dir: currentPath })
    });
    const data = await res.json();
    if (data.ok && data.folder_path) document.getElementById("cfg-default-folder").value = data.folder_path;
  } catch (_) {
    showToast("Gagal membuka dialog folder.", "error");
  }
}

async function useSampleFolder() {
  if (state.isReadOnlyDate) return;
  document.getElementById("input-folder-path").value = state.sampleMediaDir || "SAMPLE_MEDIA";
  await scanFolder(false, false);
}

async function scanFolder(silent = false, preserveSelection = false) {
  const folderPath = document.getElementById("input-folder-path").value.trim();
  const statusEl = document.getElementById("folder-status-text");
  if (!folderPath) {
    if (!silent) showToast("Pilih folder terlebih dahulu.", "error");
    return;
  }

  const prevResolved = state.resolvedFolder;
  statusEl.textContent = "Memindai folder...";
  try {
    const res = await fetch("/api/scan-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder_path: folderPath })
    });
    const data = await res.json();
    if (!data.ok) {
      state.folderFiles = [];
      state.resolvedFolder = "";
      state.selectedMedia = [];
      state.storyMedia = [];
      state.carouselIdx = 0;
      document.getElementById("media-grid").innerHTML = "";
      document.getElementById("story-media-grid").innerHTML = "";
      statusEl.innerHTML = `<span style="color:var(--danger);font-weight:600;">${escapeHtml(data.error)}</span>`;
      updateDynamicTypeUI();
      onEditorChange();
      if (!silent) showToast(data.error, "error");
      return;
    }

    const newResolved = data.resolved_path;
    const folderChanged = prevResolved && prevResolved.toLowerCase() !== newResolved.toLowerCase();
    state.folderFiles = data.files || [];
    state.resolvedFolder = newResolved;
    document.getElementById("input-folder-path").value = newResolved;

    const validNames = new Set(state.folderFiles.map(f => f.name));
    if (!preserveSelection && folderChanged) {
      state.selectedMedia = [];
      state.storyMedia = [];
      state.carouselIdx = 0;
    } else {
      state.selectedMedia = state.selectedMedia.filter(name => validNames.has(name));
      state.storyMedia = state.storyMedia.filter(name => validNames.has(name));
      if (state.carouselIdx >= state.selectedMedia.length) state.carouselIdx = 0;
    }

    statusEl.innerHTML = `<strong>${data.count}</strong> media tersedia.`;
    renderMediaGrid();
    renderStoryMediaGrid();
    updateDynamicTypeUI();
    onEditorChange();
  } catch (_) {
    statusEl.textContent = "Gagal terhubung ke server lokal.";
  }
}

function getMediaUrl(filename, customFolder = null) {
  const folder = customFolder || state.resolvedFolder;
  return `/api/media?folder=${encodeURIComponent(folder)}&file=${encodeURIComponent(filename)}`;
}

function renderMediaGrid() {
  const grid = document.getElementById("media-grid");
  grid.innerHTML = "";
  if (!state.folderFiles.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;font-size:12.5px;color:var(--text-muted);padding:10px 0;">Belum ada media.</div>`;
    return;
  }

  state.folderFiles.forEach(file => {
    const idx = state.selectedMedia.indexOf(file.name);
    const isSelected = idx !== -1;
    const item = document.createElement("div");
    item.className = "media-item" + (isSelected ? " selected" : "");
    item.onclick = () => { if (!state.isReadOnlyDate) toggleMediaSelection(file.name); };

    const url = getMediaUrl(file.name);
    const mediaTag = file.is_video
      ? `<video class="media-thumb" src="${url}" muted></video>`
      : `<img class="media-thumb" src="${url}" alt="${escapeHtml(file.name)}" loading="lazy" />`;
    const typeTag = file.is_video ? `<span class="media-badge-type">VID</span>` : (file.is_gif ? `<span class="media-badge-type">GIF</span>` : "");
    const badge = isSelected ? `<span class="media-order-badge">${idx + 1}</span>` : "";
    const safeFn = escapeHtml(file.name).replace(/'/g, "&#39;");
    const delBtn = state.isReadOnlyDate ? "" : `<button type="button" class="media-delete-btn" title="Hapus media" aria-label="Hapus media" onclick="deleteMediaItem(event, '${safeFn}')">&times;</button>`;

    item.innerHTML = `${mediaTag}${typeTag}${badge}${delBtn}<div class="media-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</div>`;
    grid.appendChild(item);
  });
}

function renderStoryMediaGrid() {
  const grid = document.getElementById("story-media-grid");
  grid.innerHTML = "";
  if (!state.folderFiles.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;color:var(--text-muted);padding:6px 0;">Pilih folder terlebih dahulu untuk memilih media Story.</div>`;
    return;
  }

  state.folderFiles.forEach(file => {
    const isSelected = state.storyMedia.includes(file.name);
    const item = document.createElement("div");
    item.className = "media-item" + (isSelected ? " selected" : "");
    item.onclick = () => {
      if (state.isReadOnlyDate) return;
      state.storyMedia = isSelected ? [] : [file.name];
      renderStoryMediaGrid();
      onEditorChange();
    };
    const url = getMediaUrl(file.name);
    const mediaTag = file.is_video ? `<video class="media-thumb" src="${url}" muted></video>` : `<img class="media-thumb" src="${url}" alt="${escapeHtml(file.name)}" loading="lazy" />`;
    const badge = isSelected ? `<span class="media-order-badge">✓</span>` : "";
    item.innerHTML = `${mediaTag}${badge}<div class="media-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</div>`;
    grid.appendChild(item);
  });
}

function toggleMediaSelection(filename) {
  const idx = state.selectedMedia.indexOf(filename);
  if (state.primaryType === "story") {
    state.selectedMedia = idx !== -1 ? [] : [filename];
  } else {
    if (idx !== -1) state.selectedMedia.splice(idx, 1);
    else {
      if (state.selectedMedia.length >= 10) {
        showToast("Maksimal 10 slide media.", "error");
        return;
      }
      state.selectedMedia.push(filename);
    }
  }
  if (state.carouselIdx >= state.selectedMedia.length) state.carouselIdx = Math.max(0, state.selectedMedia.length - 1);
  updateDynamicTypeUI();
  renderMediaGrid();
  onEditorChange();
}

function carouselStep(delta) {
  if (!state.selectedMedia.length) return;
  state.carouselIdx = (state.carouselIdx + delta + state.selectedMedia.length) % state.selectedMedia.length;
  onEditorChange();
}

// ================= LIVE PREVIEW (IG FEED & STORY) =================
function onEditorChange() {
  const titleVal = document.getElementById("input-commemorating").value.trim();
  const caption = document.getElementById("input-caption").value;
  const hashtags = document.getElementById("input-hashtags").value.trim();
  const location = document.getElementById("input-location").value.trim();
  const dateInput = document.getElementById("input-date");
  const todayWIT = getTodayWIT();

  if (!state.isReadOnlyDate && dateInput.value && dateInput.value < todayWIT) {
    dateInput.value = todayWIT;
    showToast("Tanggal tidak boleh sebelum hari ini (WIT).", "error");
  }

  const dateVal = dateInput.value || state.selectedDate;
  const timeVal = document.getElementById("input-time").value || "09:00";
  const storyCap = document.getElementById("input-story-caption").value.trim();
  const handle = state.config.ig_display_handle || "stageof.saumlaki";

  const passedNote = document.getElementById("time-passed-note");
  passedNote.style.display = (!state.isReadOnlyDate && isSchedulePassedWIT(dateVal, timeVal)) ? "block" : "none";

  if (titleVal) {
    document.getElementById("err-commemorating").style.display = "none";
    document.getElementById("input-commemorating").classList.remove("input-invalid");
  }

  document.getElementById("caption-counter").textContent = `${caption.length} / 2200`;
  scheduleHashtagRecommendations();

  const showStoryMockup = state.primaryType === "story" || (state.alsoToStory && state.previewTab === "story");
  const modeText = state.primaryType === "story"
    ? "Story / 9:16"
    : `${state.feedLabelMode}${state.alsoToStory ? " + Story" : ""} / ${state.aspectRatio}`;
  document.getElementById("preview-mode-pill").textContent = modeText;

  const feedMockup = document.getElementById("mockup-feed");
  const storyMockup = document.getElementById("mockup-story");

  feedMockup.style.display = "none";
  storyMockup.style.display = "none";

  if (showStoryMockup) {
    storyMockup.style.display = "flex";
    document.getElementById("prev-story-user").textContent = handle;
    document.getElementById("prev-story-time").textContent = `${timeVal} WIT`;

    const activeStoryList = state.primaryType === "story" ? state.selectedMedia : state.storyMedia;
    const storyBox = document.getElementById("prev-story-media-box");
    if (activeStoryList.length) {
      const f = activeStoryList[0];
      const url = getMediaUrl(f);
      const isVid = /\.(mp4|mov|m4v|avi|webm|mkv)$/i.test(f);
      storyBox.innerHTML = isVid ? `<video src="${url}" controls muted></video>` : `<img src="${url}" alt="Story Preview" />`;
    } else if (state.activeRemoteMediaUrl) {
      storyBox.innerHTML = `<img src="${state.activeRemoteMediaUrl}" alt="Story Preview" />`;
    } else {
      storyBox.innerHTML = `<div class="media-placeholder light">Pilih media 9:16 untuk Story</div>`;
    }

    const overlayEl = document.getElementById("prev-story-caption");
    const overlayText = state.primaryType === "story" ? caption.trim() : storyCap;
    if (overlayText) {
      overlayEl.style.display = "block";
      overlayEl.textContent = overlayText;
    } else {
      overlayEl.style.display = "none";
    }
  } else {
    feedMockup.style.display = "block";
    document.getElementById("prev-feed-user").textContent = handle;
    document.getElementById("prev-feed-user-cap").textContent = handle;
    document.getElementById("prev-feed-location").textContent = location || "Saumlaki, Kepulauan Tanimbar";

    document.getElementById("prev-feed-caption").textContent = caption.trim() || "Caption akan tampil di sini...";
    const hashEl = document.getElementById("prev-feed-hashtags");
    if (hashtags) {
      hashEl.style.display = "block";
      hashEl.textContent = hashtags;
    } else {
      hashEl.style.display = "none";
      hashEl.textContent = "";
    }
    document.getElementById("prev-feed-schedule").textContent = `JADWAL TAYANG: ${dateVal} ${timeVal} WIT`;

    const mediaBox = document.getElementById("prev-feed-media-box");
    mediaBox.className = "ig-media-box " + (state.aspectRatio === "1:1" ? "ratio-1-1" : (state.aspectRatio === "9:16" ? "ratio-9-16" : "ratio-4-5"));

    if (state.selectedMedia.length) {
      const activeFile = state.selectedMedia[state.carouselIdx] || state.selectedMedia[0];
      const url = getMediaUrl(activeFile);
      const isVid = /\.(mp4|mov|m4v|avi|webm|mkv)$/i.test(activeFile);
      mediaBox.innerHTML = isVid ? `<video src="${url}" controls muted></video>` : `<img src="${url}" alt="Feed Preview" />`;
    } else if (state.activeRemoteMediaUrl) {
      mediaBox.innerHTML = `<img src="${state.activeRemoteMediaUrl}" alt="Feed Preview" />`;
    } else {
      mediaBox.innerHTML = `<div class="media-placeholder">Pilih media dari folder untuk melihat preview</div>`;
    }

    const isMulti = state.selectedMedia.length > 1;
    const counterEl = document.getElementById("prev-carousel-counter");
    const leftArr = document.getElementById("prev-car-left");
    const rightArr = document.getElementById("prev-car-right");
    const dotsEl = document.getElementById("prev-carousel-dots");

    if (isMulti) {
      counterEl.style.display = "block";
      counterEl.textContent = `${state.carouselIdx + 1}/${state.selectedMedia.length}`;
      leftArr.style.display = "inline-flex";
      rightArr.style.display = "inline-flex";
      dotsEl.style.display = "flex";
      dotsEl.innerHTML = state.selectedMedia.map((_, idx) => `<span class="car-dot ${idx === state.carouselIdx ? "active" : ""}"></span>`).join("");
    } else {
      counterEl.style.display = "none";
      leftArr.style.display = "none";
      rightArr.style.display = "none";
      dotsEl.style.display = "none";
    }
  }
}

// ================= SAVE / DELETE POST =================
function getResolvedContentType() {
  if (state.primaryType === "story") return "story";
  return state.selectedMedia.length > 1 ? "feed_carousel" : "feed_single";
}

function collectEditorPayload() {
  return {
    id: state.editingPostId,
    platform: state.activePlatform,
    date: document.getElementById("input-date").value || state.selectedDate,
    time: document.getElementById("input-time").value || "09:00",
    commemorating_day: document.getElementById("input-commemorating").value.trim(),
    content_type: getResolvedContentType(),
    aspect_ratio: state.primaryType === "story" ? "9:16" : state.aspectRatio,
    folder_path: state.resolvedFolder || document.getElementById("input-folder-path").value.trim(),
    media_files: state.selectedMedia,
    caption: document.getElementById("input-caption").value,
    hashtags: document.getElementById("input-hashtags").value.trim(),
    location: document.getElementById("input-location").value.trim(),
    location_id: (document.getElementById("input-location-id")?.value || "").trim(),
    also_to_story: state.primaryType === "feed" && state.alsoToStory,
    story_media_files: state.storyMedia,
    story_caption: document.getElementById("input-story-caption").value.trim()
  };
}

function validateTitleAndMedia() {
  const input = document.getElementById("input-commemorating");
  const err = document.getElementById("err-commemorating");
  if (!input.value.trim()) {
    input.classList.add("input-invalid");
    err.style.display = "block";
    input.focus();
    showToast('Judul Postingan wajib diisi!', "error");
    return false;
  }
  if (!state.selectedMedia.length && !state.activeRemoteMediaUrl) {
    showToast('Pilih minimal 1 file media terlebih dahulu!', "error");
    return false;
  }
  return true;
}

async function savePost(silent = false, skipAutoPublish = false) {
  if (state.isReadOnlyDate) return null;
  if (!validateTitleAndMedia()) return null;

  const payload = collectEditorPayload();
  payload.skip_auto_publish = skipAutoPublish;
  try {
    const res = await fetch("/api/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data.ok) {
      showToast(data.error || "Gagal menyimpan jadwal.", "error");
      return null;
    }

    state.editingPostId = data.post.id;
    state.selectedDate = data.post.date;
    document.getElementById("btn-delete-post").style.display = "inline-flex";
    await loadPosts();
    const datePosts = getPlatformPosts()
      .filter(p => p.date === data.post.date)
      .sort((a, b) => (a.time || "").localeCompare(b.time || ""));
    renderDatePostsBar(datePosts, data.post.id);

    if (!silent) {
      if (data.auto_uploaded) {
        showToast("Jam tayang (WIT) sudah lewat: konten berhasil terunggah ke akun!", "success");
      } else if (data.publish_warning) {
        showToast("Jadwal tersimpan, namun unggah otomatis gagal: " + data.publish_warning, "error");
      } else {
        showToast("Jadwal berhasil disimpan", "success");
      }
    }
    return data;
  } catch (_) {
    showToast("Gagal terhubung ke server.", "error");
    return null;
  }
}

async function deleteCurrentPost() {
  if (state.isReadOnlyDate || !state.editingPostId) return;
  if (!confirm("Hapus konten ini dari kalender?")) return;
  await fetch(`/api/posts/${encodeURIComponent(state.editingPostId)}`, { method: "DELETE" });
  await loadPosts();
  showToast("Konten berhasil dihapus.", "success");
  switchView("calendar");
}

// ================= REVIEW MODAL =================
async function openReviewModal() {
  if (state.isReadOnlyDate) return;
  if (!validateTitleAndMedia()) return;

  const saveRes = await savePost(true, true);
  if (!saveRes || !saveRes.post) return;
  const saved = saveRes.post;

  if (saveRes.auto_uploaded) {
    showToast("Jam tayang (WIT) sudah lewat: konten langsung terunggah!", "success");
    switchView("calendar");
    return;
  }

  const checklist = document.getElementById("review-checklist");
  const apiValid = state.config.api_valid === true;

  checklist.innerHTML = `
    <li><strong>Platform:</strong> Instagram</li>
    <li><strong>Judul Postingan:</strong> ${escapeHtml(saved.commemorating_day)}</li>
    <li><strong>Rasio:</strong> ${saved.aspect_ratio}</li>
    <li><strong>File Media:</strong> ${saved.media_files.length ? escapeHtml(saved.media_files.join(", ")) : '<span style="color:var(--danger)">Belum dipilih</span>'}</li>
    <li><strong>Jadwal Tayang (WIT):</strong> ${saved.date} pukul ${saved.time} WIT</li>
    <li><strong>Status API:</strong> ${apiValid ? "Valid (Siap)" : "Belum Valid"}</li>
  `;

  const cloneTarget = document.getElementById("review-preview-clone");
  const showStory = saved.content_type === "story" || (saved.also_to_story && state.previewTab === "story");
  const sourceMockup = showStory ? document.getElementById("mockup-story") : document.getElementById("mockup-feed");
  cloneTarget.innerHTML = "";
  const cloned = sourceMockup.cloneNode(true);
  cloned.style.display = showStory ? "flex" : "block";
  cloneTarget.appendChild(cloned);

  const autoBox = document.getElementById("review-api-auto-box");
  const autoDot = document.getElementById("review-api-dot");
  const autoMsg = document.getElementById("review-api-msg");
  const btnUp = document.getElementById("btn-upload-now");
  const hasMedia = Boolean(saved.media_files && saved.media_files.length);

  autoBox.className = "api-auto-banner";
  autoDot.className = "status-dot";

  if (!hasMedia) {
    autoBox.classList.add("not-ready");
    autoDot.classList.add("dot-invalid");
    autoMsg.textContent = "Media belum dipilih. Pilih minimal 1 media untuk mengunggah.";
    btnUp.disabled = true;
  } else if (apiValid) {
    autoBox.classList.add("ready");
    autoDot.classList.add("dot-valid");
    autoMsg.textContent = "API Instagram aktif & terhubung. Siap unggah langsung ke Instagram.";
    btnUp.disabled = false;
  } else {
    autoBox.classList.add("not-ready");
    autoDot.classList.add("dot-invalid");
    autoMsg.textContent = "API Instagram belum aktif/valid. Periksa menu Config sebelum unggah.";
    btnUp.disabled = true;
  }

  document.getElementById("upload-progress-wrap").style.display = "none";
  document.getElementById("upload-progress-fill").style.width = "0%";
  document.getElementById("modal-review").style.display = "flex";
}

function closeReviewModal() {
  document.getElementById("modal-review").style.display = "none";
}

async function saveFromReview() {
  closeReviewModal();
  await savePost(false, false);
  switchView("calendar");
}

async function executeUploadNow() {
  if (!state.editingPostId) return;
  if (!validateTitleAndMedia()) return;

  const wrap = document.getElementById("upload-progress-wrap");
  const fill = document.getElementById("upload-progress-fill");
  const text = document.getElementById("upload-progress-text");
  const btn = document.getElementById("btn-upload-now");

  btn.disabled = true;
  wrap.style.display = "block";
  fill.style.width = "30%";
  text.textContent = "Mengunggah media & menghubungi API...";

  try {
    const res = await fetch(`/api/posts/${encodeURIComponent(state.editingPostId)}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    const data = await res.json();
    btn.disabled = false;
    if (!data.ok) {
      fill.style.width = "0%";
      text.textContent = data.error || "Gagal mengunggah.";
      showToast(data.error || "Gagal mengunggah.", "error");
      return;
    }
    fill.style.width = "100%";
    text.textContent = data.message;
    await loadPosts();
    showToast(data.message, "success");
    setTimeout(() => { closeReviewModal(); switchView("calendar"); }, 900);
  } catch (_) {
    btn.disabled = false;
    fill.style.width = "0%";
    text.textContent = "Gagal menghubungi server lokal.";
    showToast("Gagal menghubungi server lokal.", "error");
  }
}

// ================= CONFIG PAGE (INSTAGRAM) =================
function populateConfigForm() {
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };
  setVal("cfg-api-username", state.config.api_username || "");
  setVal("cfg-api-key", state.config.api_key || "");
  setVal("cfg-ig-handle", state.config.ig_display_handle || "stageof.saumlaki");
  setVal("cfg-default-folder", state.config.default_folder || state.sampleMediaDir || "");
  const tgToggle = document.getElementById("cfg-tg-enabled");
  if (tgToggle) tgToggle.checked = Boolean(state.config.telegram_enabled);
  const tgPub = document.getElementById("cfg-tg-notify-publish");
  if (tgPub) tgPub.checked = state.config.telegram_notify_publish !== false;
  const tgTok = document.getElementById("cfg-tg-notify-token");
  if (tgTok) tgTok.checked = state.config.telegram_notify_token !== false;
  setVal("cfg-tg-token", state.config.telegram_bot_token || "");
  setVal("cfg-tg-chat-id", state.config.telegram_chat_id || "");
  setVal(
    "cfg-tg-template",
    state.config.telegram_template ||
      "REMINDER\nBesok adalah {penanda} ({tanggal}), material postingan belum dibuat/terjadwal. Harap bisa ditindaklanjuti."
  );
  const expVal = state.config.token_expires_at || "";
  setVal("cfg-token-expires", expVal && expVal !== "never" ? expVal : "");
  const expHint = document.getElementById("cfg-token-exp-hint");
  if (expHint) {
    expHint.innerHTML = expVal === "never"
      ? "Token terdeteksi <strong>permanen (tidak kedaluwarsa)</strong>."
      : "Terisi otomatis saat klik <strong>Cek API IG</strong> (atau atur manual).";
  }
  onToggleTelegramConfig(true);
  applyLiquidGlassOpacity(state.config.liquid_glass_opacity ?? Number(localStorage.getItem("bmkg_ig_lg_opacity") || 35));
  updateUiStylePickerUI(state.config.ui_style || localStorage.getItem("bmkg_ig_ui_style") || "default");
  updateColorPalettePickerUI(state.config.color_palette || localStorage.getItem("bmkg_ig_palette") || "default");

  if (typeof applyApiBorderState === "function") {
    applyApiBorderState(state.config.api_valid);
  }
  loadLocationPresetsUI();
}

function toggleSecret(inputId, btn) {
  const el = document.getElementById(inputId);
  if (el.type === "password") {
    el.type = "text";
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
  } else {
    el.type = "password";
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
  }
}

function resetApiValidationUI() {
  ["cfg-api-username", "cfg-api-key"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.remove("input-valid", "input-invalid");
  });
  const fb = document.getElementById("api-feedback");
  if (fb) {
    fb.textContent = "";
    fb.className = "api-feedback";
  }
}

function applyApiBorderState(isValid, customMsg = "") {
  const els = [document.getElementById("cfg-api-username"), document.getElementById("cfg-api-key")].filter(Boolean);
  const fb = document.getElementById("api-feedback");
  els.forEach(el => el.classList.remove("input-valid", "input-invalid"));
  if (!fb) return;
  fb.className = "api-feedback";
  if (isValid === true) {
    els.forEach(el => el.classList.add("input-valid"));
    fb.classList.add("valid");
    fb.textContent = customMsg || "Kunci API Instagram valid.";
  } else if (isValid === false) {
    els.forEach(el => el.classList.add("input-invalid"));
    fb.classList.add("invalid");
    fb.textContent = customMsg || "Periksa kunci API kembali.";
  } else {
    fb.textContent = "";
  }
}

async function checkApiCredentials() {
  const api_username = (document.getElementById("cfg-api-username")?.value || "").trim();
  const api_key = (document.getElementById("cfg-api-key")?.value || "").trim();
  const btn = document.getElementById("btn-check-api");
  const fb = document.getElementById("api-feedback");

  if (!api_username || !api_key) {
    applyApiBorderState(false, "Username API / Account ID dan Access Token wajib diisi.");
    showToast("Lengkapi Username API dan Access Token terlebih dahulu.", "error");
    return;
  }

  btn.disabled = true;
  btn.textContent = "Memeriksa...";
  if (fb) {
    fb.className = "api-feedback";
    fb.textContent = "Menghubungi Instagram Graph API...";
  }

  try {
    const res = await fetch("/api/check-api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_username, api_key })
    });
    const data = await res.json();
    btn.disabled = false;
    btn.textContent = "Cek API IG";

    state.config.api_username = api_username;
    state.config.api_key = api_key;
    state.config.api_valid = Boolean(data.valid);
    if (data.token_expires_at) {
      state.config.token_expires_at = data.token_expires_at;
      const expInput = document.getElementById("cfg-token-expires");
      if (expInput) expInput.value = data.token_expires_at === "never" ? "" : data.token_expires_at;
    }
    updateSidebarApiStatus();
    applyApiBorderState(Boolean(data.valid), data.message);
    showToast(data.valid ? "API Instagram valid!" : (data.message || "Periksa kunci API kembali."), data.valid ? "success" : "error");
  } catch (_) {
    btn.disabled = false;
    btn.textContent = "Cek API IG";
    applyApiBorderState(false, "Gagal terhubung ke server lokal.");
    showToast("Gagal terhubung ke server lokal.", "error");
  }
}

async function saveConfig() {
  const valOf = (id) => (document.getElementById(id)?.value || "").trim();
  const apiUsername = valOf("cfg-api-username");
  const payload = {
    api_username: apiUsername,
    ig_user_id: apiUsername,
    api_key: valOf("cfg-api-key"),
    ig_display_handle: valOf("cfg-ig-handle") || "stageof.saumlaki",
    default_folder: valOf("cfg-default-folder"),
    telegram_enabled: Boolean(document.getElementById("cfg-tg-enabled")?.checked),
    telegram_notify_publish: Boolean(document.getElementById("cfg-tg-notify-publish")?.checked),
    telegram_notify_token: Boolean(document.getElementById("cfg-tg-notify-token")?.checked),
    telegram_bot_token: valOf("cfg-tg-token"),
    telegram_chat_id: valOf("cfg-tg-chat-id"),
    telegram_template: valOf("cfg-tg-template"),
    token_expires_at: valOf("cfg-token-expires") || (state.config.token_expires_at === "never" ? "never" : "")
  };
  try {
    const res = await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.ok) {
      state.config = data.config;
      updateSidebarApiStatus();
      showToast("Konfigurasi berhasil disimpan.", "success");
    } else {
      showToast(data.error || "Gagal menyimpan konfigurasi.", "error");
    }
  } catch (_) {
    showToast("Gagal menyimpan konfigurasi.", "error");
  }
}

function setInsightPeriod(period) {
  state.insightPeriod = period;
  state.insightPage = 1;
  document.querySelectorAll("#seg-insight-period .seg-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.val === period);
  });
  positionGlider("seg-insight-period", "glider-insight-period", false);
  loadInsights();
}

async function syncActivePlatformInsights() {
  const btn = document.getElementById("btn-sync-insights");
  const lbl = document.getElementById("btn-sync-label");
  btn.disabled = true;
  btn.classList.add("syncing");
  lbl.textContent = "Menyinkronkan...";

  try {
    const res = await fetch("/api/insights/sync", { method: "POST" });
    const data = await res.json();
    btn.disabled = false;
    btn.classList.remove("syncing");
    lbl.textContent = "Sinkronisasi IG";

    if (!data.ok) {
      showToast(data.error || "Gagal sinkronisasi.", "error");
      return;
    }

    showToast(data.message || "Sinkronisasi selesai!", "success");
    await loadConfig();
    await loadPosts();
    await loadInsights();
  } catch (_) {
    btn.disabled = false;
    btn.classList.remove("syncing");
    lbl.textContent = "Sinkronisasi IG";
    showToast("Gagal menghubungi server untuk sinkronisasi.", "error");
  }
}

function animateNumber(el, targetVal) {
  const start = 0;
  const duration = 850;
  const startTime = performance.now();
  const step = (now) => {
    const progress = Math.min((now - startTime) / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    el.textContent = Math.round(start + (targetVal - start) * eased).toLocaleString("id-ID");
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

async function loadInsights() {
  document.getElementById("ins-page-title").textContent = "Insight Instagram";
  document.getElementById("ins-account-handle").textContent = state.config.ig_display_handle || "stageof.saumlaki";
  document.getElementById("btn-sync-label").textContent = "Sinkronisasi IG";
  document.getElementById("ins-kpi-lbl-1").textContent = "Total Kunjungan Profil";
  document.getElementById("ins-kpi-lbl-4").textContent = "Postingan Terunggah";
  document.getElementById("ins-chart-title").textContent = "Grafik Tren Tayangan & Kunjungan";
  document.getElementById("ins-legend-2").textContent = "Kunjungan";
  document.getElementById("ins-table-title").textContent = "Insight Per Postingan Terunggah";
  document.getElementById("fopt-saves").style.display = "block";

  try {
    const res = await fetch(`/api/insights?platform=instagram&period=${encodeURIComponent(state.insightPeriod)}`);
    const data = await res.json();
    if (!data.ok) return;

    state.insightFollowers = data.followers_count || 0;
    const fPill = document.getElementById("ins-followers-pill");
    if (state.insightFollowers > 0) {
      fPill.style.display = "inline-block";
      fPill.textContent = `${state.insightFollowers.toLocaleString("id-ID")} Pengikut`;
    } else {
      fPill.style.display = "none";
    }

    document.getElementById("ins-last-synced").textContent = data.last_synced ? `Terakhir sinkron: ${data.last_synced}` : "Belum disinkronkan";

    const t = data.totals;
    animateNumber(document.getElementById("ins-kpi-visits"), t.profile_visits || 0);
    animateNumber(document.getElementById("ins-kpi-views"), t.views || 0);
    animateNumber(document.getElementById("ins-kpi-interactions"), t.interactions || 0);
    animateNumber(document.getElementById("ins-kpi-posts"), t.posts_count || 0);

    state.insightPosts = data.posts || [];
    state.insightPage = 1;
    renderTrendChart(data.series || [], "Kunjungan Profil");
    renderInteractionBars(t);
    updateSortUI();
    renderInsightPostsList();
    requestAnimationFrame(syncAllGliders);
  } catch (err) {
    console.error("Gagal memuat insight:", err);
  }
}

function formatCompactNum(num) {
  const n = Number(num || 0);
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, "") + " jt";
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + " rb";
  return n.toLocaleString("id-ID");
}

function buildSmoothCurvePath(pts) {
  if (!pts.length) return "";
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function renderTrendChart(series, secondaryLabel) {
  const wrap = document.getElementById("insight-trend-chart");
  const infoBox = document.getElementById("chart-click-info");
  infoBox.innerHTML = `<span>Klik titik pada grafik untuk melihat rincian tanggal, Views, dan ${secondaryLabel}.</span>`;

  if (!series.length) {
    wrap.innerHTML = `<div class="media-placeholder">Belum ada data grafik pada periode ini.</div>`;
    return;
  }

  wrap.style.animation = "none";
  void wrap.offsetWidth;
  wrap.style.animation = "";

  const W = 640, H = 232, padL = 50, padR = 20, padT = 18, padB = 34;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const rawMax = Math.max(4, ...series.map(s => Math.max(s.views, s.visits)));
  // Round Y-axis ceiling to a clean nice number
  const niceStep = Math.pow(10, Math.floor(Math.log10(rawMax))) / 2;
  const maxVal = Math.max(4, Math.ceil(rawMax / niceStep) * niceStep);
  const xStep = series.length > 1 ? innerW / (series.length - 1) : innerW;

  const clampY = (val) => Math.min(padT + innerH, Math.max(padT, padT + innerH - (val / maxVal) * innerH));

  const viewPts = series.map((s, idx) => ({ x: padL + idx * xStep, y: clampY(s.views), ...s }));
  const visitPts = series.map((s, idx) => ({ x: padL + idx * xStep, y: clampY(s.visits), ...s }));

  const viewsD = buildSmoothCurvePath(viewPts);
  const visitsD = buildSmoothCurvePath(visitPts);
  const baseLineY = (padT + innerH).toFixed(1);
  const areaViewsD = `${viewsD} L ${viewPts[viewPts.length - 1].x.toFixed(1)} ${baseLineY} L ${viewPts[0].x.toFixed(1)} ${baseLineY} Z`;
  const areaVisitsD = `${visitsD} L ${visitPts[visitPts.length - 1].x.toFixed(1)} ${baseLineY} L ${visitPts[0].x.toFixed(1)} ${baseLineY} Z`;

  let gridLines = "";
  const steps = 4;
  for (let i = 0; i <= steps; i++) {
    const gy = padT + (innerH / steps) * i;
    const labelVal = Math.round(maxVal - (maxVal / steps) * i);
    gridLines += `
      <line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}" stroke="var(--border)" stroke-dasharray="${i === steps ? "none" : "4 4"}" />
      <text class="chart-axis-text" x="${padL - 10}" y="${(gy + 4).toFixed(1)}" text-anchor="end">${formatCompactNum(labelVal)}</text>
    `;
  }

  // Show every label cleanly (skip alternating if > 10 points so labels never crowd)
  const labelSkip = series.length > 10 ? Math.max(2, Math.ceil(series.length / 8)) : 1;
  const xLabels = viewPts.map((p, idx) => {
    if (idx % labelSkip !== 0 && idx !== viewPts.length - 1) return "";
    return `<text class="chart-axis-x" x="${p.x.toFixed(1)}" y="${H - 8}" text-anchor="middle">${p.label}</text>`;
  }).join("");

  const viewCircles = viewPts.map((p, idx) =>
    `<circle class="trend-point-views" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" data-idx="${idx}" />`
  ).join("");
  const visitCircles = visitPts.map((p, idx) =>
    `<circle class="trend-point-visits" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" data-idx="${idx}" />`
  ).join("");

  wrap.innerHTML = `
    <div class="chart-tooltip" id="chart-tooltip"></div>
    <svg class="trend-svg" viewBox="0 0 ${W} ${H}">
      <defs>
        <linearGradient id="areaGreenGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--views-green, #10b981)" stop-opacity="0.24" />
          <stop offset="100%" stop-color="var(--views-green, #10b981)" stop-opacity="0.01" />
        </linearGradient>
        <linearGradient id="areaVisitGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--chart-visit-color)" stop-opacity="0.16" />
          <stop offset="100%" stop-color="var(--chart-visit-color)" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      ${gridLines}
      <line class="chart-crosshair" id="chart-crosshair" x1="0" y1="${padT}" x2="0" y2="${padT + innerH}" />
      <path class="trend-area-path" d="${areaViewsD}" fill="url(#areaGreenGrad)" />
      <path class="trend-area-path" d="${areaVisitsD}" fill="url(#areaVisitGrad)" />
      <path class="trend-visits-path" d="${visitsD}" />
      <path class="trend-views-path" d="${viewsD}" />
      ${xLabels}
      ${visitCircles}
      ${viewCircles}
    </svg>
  `;

  const tooltip = document.getElementById("chart-tooltip");
  const crosshair = document.getElementById("chart-crosshair");

  const showPointDetail = (idx, ptEl, isClick = false) => {
    const item = viewPts[idx];
    if (crosshair) {
      crosshair.setAttribute("x1", item.x.toFixed(1));
      crosshair.setAttribute("x2", item.x.toFixed(1));
      crosshair.style.opacity = "1";
    }
    if (isClick) {
      wrap.querySelectorAll(".selected").forEach(el => el.classList.remove("selected"));
      wrap.querySelectorAll(`[data-idx="${idx}"]`).forEach(el => el.classList.add("selected"));
      infoBox.innerHTML = `
        <span class="chart-info-pill">Periode: <strong>${item.date}</strong></span>
        <span class="chart-info-pill"><i class="dot dot-views-green"></i> Views: <strong style="color:var(--views-green)">${item.views.toLocaleString("id-ID")}</strong></span>
        <span class="chart-info-pill"><i class="dot dot-sky"></i> ${secondaryLabel}: <strong style="color:var(--chart-visit-color)">${item.visits.toLocaleString("id-ID")}</strong></span>
      `;
    } else {
      tooltip.innerHTML = `
        <div class="chart-tt-date">${item.date}</div>
        <div class="chart-tt-row"><span class="chart-tt-lbl"><i class="dot dot-views-green"></i> Views</span><strong>${item.views.toLocaleString("id-ID")}</strong></div>
        <div class="chart-tt-row"><span class="chart-tt-lbl"><i class="dot dot-sky"></i> ${secondaryLabel}</span><strong>${item.visits.toLocaleString("id-ID")}</strong></div>
      `;
      const rect = wrap.getBoundingClientRect();
      const ptRect = ptEl.getBoundingClientRect();
      const leftPx = Math.max(70, Math.min(rect.width - 70, ptRect.left - rect.left + ptRect.width / 2));
      tooltip.style.left = `${leftPx}px`;
      tooltip.style.top = `${ptRect.top - rect.top - 4}px`;
      tooltip.style.opacity = "1";
    }
  };

  wrap.querySelectorAll(".trend-point-views, .trend-point-visits").forEach(pt => {
    const idx = Number(pt.dataset.idx);
    pt.addEventListener("mouseenter", () => showPointDetail(idx, pt, false));
    pt.addEventListener("mouseleave", () => {
      tooltip.style.opacity = "0";
      if (crosshair) crosshair.style.opacity = "0";
    });
    pt.addEventListener("click", () => showPointDetail(idx, pt, true));
  });
}

function renderInteractionBars(totals) {
  const container = document.getElementById("insight-interaction-bars");
  const items = [
    { label: "Like", val: totals.likes || 0 },
    { label: "Save", val: totals.saves || 0 },
    { label: "Share", val: totals.shares || 0 },
    { label: "Komentar", val: totals.comments || 0 }
  ];
  const maxVal = Math.max(1, ...items.map(i => i.val));
  const sumVal = Math.max(1, items.reduce((acc, i) => acc + i.val, 0));

  container.innerHTML = items.map(item => {
    const sharePct = Math.round((item.val / sumVal) * 100);
    return `
    <div class="bar-row">
      <div class="bar-row-head">
        <span>${item.label}</span>
        <span class="bar-row-val">${item.val.toLocaleString("id-ID")}<span class="bar-row-pct">(${sharePct}%)</span></span>
      </div>
      <div class="bar-track"><div class="bar-fill" data-pct="${Math.round((item.val / maxVal) * 100)}"></div></div>
    </div>`;
  }).join("");

  setTimeout(() => {
    container.querySelectorAll(".bar-fill").forEach(bar => { bar.style.width = `${bar.dataset.pct}%`; });
  }, 180);
}

// ================= FILTER, RANKING & PAGINATION =================
function toggleFilterMenu(e) {
  e.stopPropagation();
  const menu = document.getElementById("insight-filter-menu");
  const btn = document.getElementById("btn-insight-filter");
  const isOpen = menu.style.display === "block";
  menu.style.display = isOpen ? "none" : "block";
  btn.classList.toggle("active", !isOpen);
}

function setInsightSortBy(by) {
  state.insightSortBy = by;
  state.insightPage = 1;
  document.getElementById("insight-filter-menu").style.display = "none";
  document.getElementById("btn-insight-filter").classList.remove("active");
  updateSortUI();
  renderInsightPostsList();
}

function toggleInsightSortDir() {
  state.insightSortDir = state.insightSortDir === "desc" ? "asc" : "desc";
  state.insightPage = 1;
  updateSortUI();
  renderInsightPostsList();
}

function updateSortUI() {
  const mapIds = {
    time: "fopt-time", engagement_rate: "fopt-er", views: "fopt-views",
    interactions: "fopt-interactions", likes: "fopt-likes", comments: "fopt-comments",
    saves: "fopt-saves", shares: "fopt-shares"
  };
  Object.entries(mapIds).forEach(([k, id]) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("active", state.insightSortBy === k);
  });
  const lbl = SORT_LABELS[state.insightSortBy] || SORT_LABELS.time;
  document.getElementById("sort-status-pill").textContent = lbl[state.insightSortDir];
}

function getEngagementRate(post) {
  const ins = post.insights || {};
  if (state.insightFollowers > 0) {
    return Number((((ins.likes || 0) + (ins.comments || 0)) / state.insightFollowers * 100).toFixed(2));
  }
  return typeof ins.engagement_rate === "number" ? ins.engagement_rate : 0;
}

function getTotalInteractions(post) {
  const ins = post.insights || {};
  return (ins.likes || 0) + (ins.comments || 0) + (ins.saves || 0) + (ins.shares || 0);
}

function getMetricSortValue(post, key) {
  const ins = post.insights || {};
  switch (key) {
    case "engagement_rate": return getEngagementRate(post);
    case "views": return ins.views || 0;
    case "interactions": return getTotalInteractions(post);
    case "likes": return ins.likes || 0;
    case "comments": return ins.comments || 0;
    case "saves": return ins.saves || 0;
    case "shares": return ins.shares || 0;
    default: return 0;
  }
}

function setInsightPage(pageNum, showAll = false) {
  state.insightShowAll = showAll;
  state.insightPage = pageNum;
  renderInsightPostsList();
}

function renderInsightPostsList() {
  const list = document.getElementById("insight-posts-list");
  const pagBar = document.getElementById("insight-pagination");
  const summaryEl = document.getElementById("ins-page-summary");
  if (!state.insightPosts.length) {
    list.innerHTML = `<div class="media-placeholder">Belum ada konten terunggah. Klik <strong>Sinkronisasi IG</strong> untuk menarik data asli.</div>`;
    pagBar.style.display = "none";
    summaryEl.textContent = "Menampilkan 0 postingan";
    return;
  }

  const sorted = [...state.insightPosts].sort((a, b) => {
    let cmp = 0;
    if (state.insightSortBy === "time") {
      cmp = `${a.date || ""} ${a.time || ""}`.localeCompare(`${b.date || ""} ${b.time || ""}`);
    } else {
      cmp = getMetricSortValue(a, state.insightSortBy) - getMetricSortValue(b, state.insightSortBy);
      if (cmp === 0) cmp = (a.insights?.views || 0) - (b.insights?.views || 0);
      if (cmp === 0) cmp = getTotalInteractions(a) - getTotalInteractions(b);
      if (cmp === 0) cmp = `${a.date || ""} ${a.time || ""}`.localeCompare(`${b.date || ""} ${b.time || ""}`);
    }
    return state.insightSortDir === "desc" ? -cmp : cmp;
  });

  const totalItems = sorted.length;
  const totalPages = Math.ceil(totalItems / state.insightPageSize);
  if (state.insightPage > totalPages) state.insightPage = totalPages;

  const visiblePosts = state.insightShowAll
    ? sorted
    : sorted.slice((state.insightPage - 1) * state.insightPageSize, state.insightPage * state.insightPageSize);

  const startIdx = state.insightShowAll ? 1 : (state.insightPage - 1) * state.insightPageSize + 1;
  const endIdx = state.insightShowAll ? totalItems : Math.min(state.insightPage * state.insightPageSize, totalItems);
  summaryEl.textContent = `Menampilkan ${startIdx}-${endIdx} dari ${totalItems} postingan`;

  list.innerHTML = "";
  visiblePosts.forEach(p => {
    const ins = p.insights || {};
    const er = getEngagementRate(p);
    let thumbUrl = p.media_url || ((p.media_files && p.media_files[0]) ? getMediaUrl(p.media_files[0], p.folder_path) : "");
    const typeLabel = p.content_type === "story" ? "Story IG" : (p.content_type === "feed_carousel" ? "Carousel" : "Feed");
    const hasLink = Boolean(p.permalink);
    const col4Val = ins.saves || 0;
    const col4Lbl = "Save";

    const row = document.createElement("div");
    row.className = "ins-post-row";
    row.onclick = () => row.classList.toggle("expanded");

    row.innerHTML = `
      <div class="ins-post-main">
        ${thumbUrl ? `<img class="ins-post-thumb" src="${thumbUrl}" alt="${escapeHtml(p.commemorating_day)}" />` : `<div class="ins-post-thumb"></div>`}
        <div class="ins-post-info">
          <span class="ins-post-title" title="${escapeHtml(p.commemorating_day)}">${escapeHtml(p.commemorating_day)}</span>
          <span class="ins-post-meta">${p.date} ${p.time} WIT | ${typeLabel}${p.also_to_story ? " + Story" : ""}</span>
        </div>
        <div class="ins-metric">
          <span class="ins-metric-val" style="color:var(--views-green)">${(ins.views || 0).toLocaleString("id-ID")}</span>
          <span class="ins-metric-lbl">View</span>
        </div>
        <div class="ins-metric">
          <span class="ins-metric-val">${(ins.likes || 0).toLocaleString("id-ID")}</span>
          <span class="ins-metric-lbl">Like</span>
        </div>
        <div class="ins-metric">
          <span class="ins-metric-val">${(ins.comments || 0).toLocaleString("id-ID")}</span>
          <span class="ins-metric-lbl">Komen</span>
        </div>
        <div class="ins-metric">
          <span class="ins-metric-val">${col4Val.toLocaleString("id-ID")}</span>
          <span class="ins-metric-lbl">${col4Lbl}</span>
        </div>
        <div class="ins-er-wrap">
          <div class="ins-metric">
            <span class="ins-metric-val" style="color:var(--sky-600)">${er.toFixed(2)}%</span>
            <span class="ins-metric-lbl">ER</span>
          </div>
          <a href="${hasLink ? escapeHtml(p.permalink) : "#"}" target="_blank" rel="noopener noreferrer" class="ext-link-btn ${hasLink ? "" : "disabled"}" title="${hasLink ? "Buka Postingan" : "Tautan belum tersedia"}" onclick="event.stopPropagation();">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <line x1="7" y1="17" x2="17" y2="7" /><polyline points="7 7 17 7 17 17" />
            </svg>
          </a>
        </div>
      </div>
      <div class="ins-post-detail">
        <div>${escapeHtml(p.caption || "Tidak ada caption.")}</div>
        <div class="ins-detail-pills">
          <span class="ins-detail-pill">Jangkauan: ${(ins.reach || 0).toLocaleString("id-ID")}</span>
          <span class="ins-detail-pill">Kunjungan Profil: ${(ins.profile_visits || 0).toLocaleString("id-ID")}</span>
          <span class="ins-detail-pill">Bagikan (Share): ${(ins.shares || 0).toLocaleString("id-ID")}</span>
          <span class="ins-detail-pill">Total Interaksi: ${getTotalInteractions(p).toLocaleString("id-ID")}</span>
          <span class="ins-detail-pill">ER: ${er.toFixed(2)}%</span>
        </div>
      </div>
    `;
    list.appendChild(row);
  });

  if (totalItems > state.insightPageSize) {
    pagBar.style.display = "flex";
    const cur = state.insightPage;
    const pages = buildSmartPagination(cur, totalPages);
    let html = "";

    // Prev arrow
    html += `<button type="button" class="page-btn" ${cur <= 1 || state.insightShowAll ? "disabled" : ""} onclick="setInsightPage(${Math.max(1, cur - 1)}, false)" aria-label="Halaman sebelumnya">&#8249;</button>`;

    pages.forEach(item => {
      if (item === "...") {
        html += `<span class="page-ellipsis">...</span>`;
      } else {
        const isActive = !state.insightShowAll && cur === item;
        html += `<button type="button" class="page-btn ${isActive ? "active" : ""}" onclick="setInsightPage(${item}, false)">${item}</button>`;
      }
    });

    // Next arrow
    html += `<button type="button" class="page-btn" ${cur >= totalPages || state.insightShowAll ? "disabled" : ""} onclick="setInsightPage(${Math.min(totalPages, cur + 1)}, false)" aria-label="Halaman berikutnya">&#8250;</button>`;

    html += `<button type="button" class="page-btn ${state.insightShowAll ? "active" : ""}" onclick="setInsightPage(1, true)">Semua</button>`;
    pagBar.innerHTML = html;
  } else {
    pagBar.style.display = "none";
  }
}

// ================= UTILS =================
function escapeHtml(str) {
  return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function showToast(msg, type = "info") {
  const container = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function buildSmartPagination(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  if (current <= 3) {
    return [1, 2, 3, 4, "...", total - 1, total];
  }
  if (current >= total - 2) {
    return [1, 2, "...", total - 3, total - 2, total - 1, total];
  }
  return [1, "...", current - 1, current, current + 1, "...", total];
}


// ================= V17: HASHTAG QUICK ACCESS & POST ANALYSIS =================
let hashtagRecTimer = null;

function scheduleHashtagRecommendations() {
  if (hashtagRecTimer) clearTimeout(hashtagRecTimer);
  hashtagRecTimer = setTimeout(fetchHashtagRecommendations, 260);
}

async function fetchHashtagRecommendations() {
  const quickEl = document.getElementById("hashtag-quick-list");
  const restoreBtn = document.getElementById("btn-restore-hashtags");
  if (!quickEl) return;

  const title = (document.getElementById("input-commemorating")?.value || "").trim();
  const caption = document.getElementById("input-caption")?.value || "";
  const hashtags = document.getElementById("input-hashtags")?.value || "";
  const location = (document.getElementById("input-location")?.value || "").trim();

  try {
    const res = await fetch("/api/hashtags/recommendations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, caption, hashtags, location })
    });
    const data = await res.json();
    if (!data.ok) return;

    if (restoreBtn) {
      restoreBtn.style.display = (data.dismissed_count || 0) > 0 ? "inline-block" : "none";
    }

    const quick = data.quick_access || [];
    const seen = new Set(quick.map(i => i.tag.toLowerCase()));
    const combined = [...quick];
    (data.post_suggestions || []).forEach(tag => {
      if (!seen.has(tag.toLowerCase())) {
        seen.add(tag.toLowerCase());
        combined.push({ tag, count: 0, applied: false });
      }
    });

    if (!combined.length) {
      quickEl.innerHTML = `<span class="hashtag-empty-hint">Muncul otomatis setelah tagar dipakai minimal 2x.</span>`;
    } else {
      quickEl.innerHTML = combined.map(item => `
        <div class="ht-chip ${item.applied ? "applied" : ""}" onclick="applyRecommendedHashtag('${escapeHtml(item.tag)}')" title="Klik untuk menambah ke kolom Hashtag">
          <span>${escapeHtml(item.tag)}</span>
          ${item.count ? `<span class="ht-chip-count">${item.count}x</span>` : ""}
          <button type="button" class="ht-chip-x" title="Hapus dari Rekomendasi Tagar" aria-label="Hapus ${escapeHtml(item.tag)}" onclick="event.stopPropagation(); dismissHashtag('${escapeHtml(item.tag)}')">&times;</button>
        </div>
      `).join("");
    }
  } catch (_) {}
}

function applyRecommendedHashtag(tag) {
  if (state.isReadOnlyDate) return;
  const input = document.getElementById("input-hashtags");
  if (!input) return;
  const current = input.value.trim();
  const tokens = current ? current.split(/\s+/) : [];
  const exists = tokens.some(t => t.toLowerCase() === tag.toLowerCase());
  if (!exists) {
    tokens.push(tag);
    input.value = tokens.join(" ") + " ";
    input.focus();
    onEditorChange();
    showToast(`Ditambahkan ${tag}`, "success");
  }
}

async function dismissHashtag(tag) {
  try {
    const res = await fetch("/api/hashtags/dismiss", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tag })
    });
    const data = await res.json();
    if (data.ok) {
      showToast(`${tag} dihapus dari rekomendasi.`, "info");
      fetchHashtagRecommendations();
    }
  } catch (_) {
    showToast("Gagal menghapus hashtag.", "error");
  }
}

async function restoreDismissedHashtags() {
  try {
    const res = await fetch("/api/hashtags/restore", { method: "POST" });
    const data = await res.json();
    if (data.ok) {
      showToast(data.message || "Rekomendasi dipulihkan.", "success");
      fetchHashtagRecommendations();
    }
  } catch (_) {}
}


// ================= V19: CALENDAR RIGHT-CLICK MARKERS =================
async function loadMarkers() {
  try {
    const res = await fetch("/api/markers");
    const data = await res.json();
    if (data.ok) {
      state.markers = data.markers || {};
    }
  } catch (_) {}
}

function closeCalContextPopover() {
  const pop = document.getElementById("cal-ctx-popover");
  if (pop) pop.style.display = "none";
}

function openCalContextPopover(e, isoDate) {
  e.preventDefault();
  e.stopPropagation();
  const pop = document.getElementById("cal-ctx-popover");
  const content = document.getElementById("cal-ctx-content");
  if (!pop || !content) return;

  const existing = state.markers[isoDate] || "";
  if (existing) {
    content.innerHTML = `
      <div class="cal-ctx-title">Hapus Penanda?</div>
      <div class="cal-ctx-sub">${escapeHtml(existing)}</div>
      <div class="cal-ctx-btns">
        <button type="button" class="cal-ctx-btn" onclick="closeCalContextPopover()">Tidak</button>
        <button type="button" class="cal-ctx-btn danger" onclick="confirmDeleteMarker('${isoDate}')">Ya</button>
      </div>
    `;
  } else {
    content.innerHTML = `
      <button type="button" class="cal-ctx-action-btn" onclick="showAddMarkerForm('${isoDate}')">
        <span>Berikan Penanda</span>
      </button>
    `;
  }

  pop.style.display = "block";
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rect = pop.getBoundingClientRect();
  const left = Math.min(e.clientX, vw - rect.width - 12);
  const top = Math.min(e.clientY, vh - rect.height - 12);
  pop.style.left = `${Math.max(10, left)}px`;
  pop.style.top = `${Math.max(10, top)}px`;
}

function showAddMarkerForm(isoDate) {
  const content = document.getElementById("cal-ctx-content");
  if (!content) return;
  content.innerHTML = `
    <div class="cal-ctx-title">Berikan Penanda</div>
    <input type="text" id="cal-ctx-marker-input" class="cal-ctx-input" maxlength="80" placeholder="Misal: Hari Kemerdekaan ke-81" onkeydown="if(event.key==='Enter'){event.preventDefault();submitSaveMarker('${isoDate}');}" />
    <div class="cal-ctx-btns">
      <button type="button" class="cal-ctx-btn" onclick="closeCalContextPopover()">Batal</button>
      <button type="button" class="cal-ctx-btn primary" onclick="submitSaveMarker('${isoDate}')">Simpan</button>
    </div>
  `;
  setTimeout(() => document.getElementById("cal-ctx-marker-input")?.focus(), 20);
}

async function submitSaveMarker(isoDate) {
  const text = (document.getElementById("cal-ctx-marker-input")?.value || "").trim();
  if (!text) {
    showToast("Teks penanda tidak boleh kosong.", "error");
    return;
  }
  try {
    const res = await fetch("/api/markers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: isoDate, text })
    });
    const data = await res.json();
    if (data.ok) {
      state.markers = data.markers || state.markers;
      closeCalContextPopover();
      renderCalendar();
      showToast("Penanda berhasil ditambahkan.", "success");
    } else {
      showToast(data.error || "Gagal menyimpan penanda.", "error");
    }
  } catch (_) {
    showToast("Gagal terhubung ke server.", "error");
  }
}

async function confirmDeleteMarker(isoDate) {
  try {
    const res = await fetch(`/api/markers/${encodeURIComponent(isoDate)}`, { method: "DELETE" });
    const data = await res.json();
    if (data.ok) {
      state.markers = data.markers || {};
      closeCalContextPopover();
      renderCalendar();
      showToast("Penanda berhasil dihapus.", "info");
    }
  } catch (_) {
    showToast("Gagal menghapus penanda.", "error");
  }
}


// ================= V20: INSTAGRAM LOCATION AUTOCOMPLETE =================
let locSearchTimer = null;

function onLocationInput() {
  if (document.getElementById("input-location-id")) {
    document.getElementById("input-location-id").value = "";
  }
  onEditorChange();
  if (locSearchTimer) clearTimeout(locSearchTimer);
  locSearchTimer = setTimeout(fetchLocationSuggestions, 250);
}

async function fetchLocationSuggestions() {
  const input = document.getElementById("input-location");
  const drop = document.getElementById("location-dropdown");
  if (!input || !drop || state.isReadOnlyDate) return;
  const q = input.value.trim();
  drop.innerHTML = `<div class="loc-opt-sub" style="padding:7px 10px;">Mencari lokasi...</div>`;
  drop.style.display = "block";
  try {
    const res = await fetch(`/api/locations/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    if (!data.ok || !data.results || !data.results.length) {
      drop.innerHTML = `<div class="loc-opt-sub" style="padding:7px 10px;">Lokasi tidak ditemukan (tetap bisa dipakai sebagai teks).</div>`;
      drop.style.display = "block";
      return;
    }
    drop.innerHTML = data.results.map(item => {
      const safeName = escapeHtml(item.name).replace(/'/g, "&#39;");
      const safeId = escapeHtml(item.id || "").replace(/'/g, "&#39;");
      const badge = item.id ? "Meta ID" : (data.source === "osm" ? "Peta" : "Preset");
      return `
      <button type="button" class="loc-opt" onclick="selectLocationSuggestion('${safeName}', '${safeId}')">
        <span class="loc-opt-name">${escapeHtml(item.name)}</span>
        <span class="loc-opt-sub">${escapeHtml(item.city || "")}${item.city ? " · " : ""}${badge}</span>
      </button>
    `;
    }).join("");
    drop.style.display = "block";
  } catch (_) {
    drop.innerHTML = `<div class="loc-opt-sub" style="padding:7px 10px;">Gagal memuat saran lokasi.</div>`;
    drop.style.display = "block";
  }
}

function selectLocationSuggestion(name, locId) {
  const input = document.getElementById("input-location");
  const idInput = document.getElementById("input-location-id");
  const drop = document.getElementById("location-dropdown");
  if (input) input.value = name;
  if (idInput) idInput.value = locId || "";
  if (drop) drop.style.display = "none";
  onEditorChange();
}


// ================= V23: TELEGRAM REMINDER CONFIG =================
function onToggleTelegramConfig(skipSave = false) {
  const enabled = Boolean(document.getElementById("cfg-tg-enabled")?.checked);
  const wrap = document.getElementById("cfg-tg-fields");
  const testBtn = document.getElementById("btn-test-tg");
  if (wrap) {
    wrap.classList.toggle("is-disabled", !enabled);
    wrap.querySelectorAll("input, textarea").forEach(el => {
      el.disabled = !enabled;
    });
  }
  if (testBtn) testBtn.disabled = !enabled;
  if (!skipSave) {
    state.config.telegram_enabled = enabled;
    autoSaveTelegramPrefs();
  }
}

async function autoSaveTelegramPrefs() {
  const payload = {
    telegram_enabled: Boolean(document.getElementById("cfg-tg-enabled")?.checked),
    telegram_notify_publish: Boolean(document.getElementById("cfg-tg-notify-publish")?.checked),
    telegram_notify_token: Boolean(document.getElementById("cfg-tg-notify-token")?.checked)
  };
  try {
    const res = await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.ok) state.config = data.config;
  } catch (_) {}
}

async function testTelegramReminder() {
  const enabled = Boolean(document.getElementById("cfg-tg-enabled")?.checked);
  if (!enabled) return;
  const token = (document.getElementById("cfg-tg-token")?.value || "").trim();
  const chatId = (document.getElementById("cfg-tg-chat-id")?.value || "").trim();
  const template = (document.getElementById("cfg-tg-template")?.value || "").trim();
  const btn = document.getElementById("btn-test-tg");

  if (!token || !chatId) {
    showToast("Isi Bot Token dan Chat ID Telegram terlebih dahulu.", "error");
    return;
  }

  btn.disabled = true;
  btn.textContent = "Mengirim...";
  try {
    const res = await fetch("/api/telegram/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        telegram_bot_token: token,
        telegram_chat_id: chatId,
        telegram_template: template
      })
    });
    const data = await res.json();
    btn.disabled = false;
    btn.textContent = "Test Kirim";
    showToast(data.message || (data.ok ? "Pesan test terkirim!" : "Gagal mengirim."), data.ok ? "success" : "error");
  } catch (_) {
    btn.disabled = false;
    btn.textContent = "Test Kirim";
    showToast("Gagal menghubungi server lokal.", "error");
  }
}


// ================= V26: LOCATION PRESETS MANAGER (OPSI B) =================
async function loadLocationPresetsUI() {
  const listEl = document.getElementById("cfg-loc-preset-list");
  if (!listEl) return;
  try {
    const res = await fetch("/api/locations/presets");
    const data = await res.json();
    const presets = data.presets || [];
    if (!presets.length) {
      listEl.innerHTML = `<div class="helper-text" style="margin:0;">Belum ada lokasi favorit.</div>`;
      return;
    }
    listEl.innerHTML = presets.map((p, idx) => `
      <div class="loc-preset-item">
        <div class="loc-preset-info">
          <span class="loc-preset-name">${escapeHtml(p.name)}</span>
          <span class="loc-preset-id">${p.id ? "Meta ID: " + escapeHtml(p.id) : "Belum ada Meta ID (hanya preview)"}</span>
        </div>
        <button type="button" class="loc-preset-del" title="Hapus lokasi" onclick="deleteLocationPreset(${idx})">&times;</button>
      </div>
    `).join("");
  } catch (_) {}
}

async function addLocationPreset() {
  const nameEl = document.getElementById("cfg-loc-name");
  const idEl = document.getElementById("cfg-loc-id");
  const name = (nameEl?.value || "").trim();
  const id = (idEl?.value || "").trim();
  if (!name) {
    showToast("Nama lokasi wajib diisi.", "error");
    return;
  }
  try {
    const res = await fetch("/api/locations/presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, id })
    });
    const data = await res.json();
    if (data.ok) {
      if (nameEl) nameEl.value = "";
      if (idEl) idEl.value = "";
      loadLocationPresetsUI();
      showToast("Lokasi favorit disimpan.", "success");
    } else {
      showToast(data.error || "Gagal menyimpan lokasi.", "error");
    }
  } catch (_) {
    showToast("Gagal terhubung ke server.", "error");
  }
}

async function deleteLocationPreset(idx) {
  try {
    const res = await fetch(`/api/locations/presets/${idx}`, { method: "DELETE" });
    const data = await res.json();
    if (data.ok) {
      loadLocationPresetsUI();
      showToast("Lokasi dihapus.", "info");
    }
  } catch (_) {}
}


// ================= V36: UNIFIED MEDIA UPLOAD, DELETE & ENVIRONMENT CHECK =================
function triggerRemoteMediaUpload() {
  if (state.isReadOnlyDate) return;
  const inp = document.getElementById("input-remote-upload");
  if (inp) {
    inp.value = "";
    inp.click();
  }
}

function triggerRemoteFolderUpload() {
  if (state.isReadOnlyDate) return;
  const inp = document.getElementById("input-remote-folder");
  if (inp) {
    inp.value = "";
    inp.click();
  }
}

async function handleRemoteMediaUpload(e) {
  const rawFiles = e.target?.files;
  if (!rawFiles || !rawFiles.length) return;

  const allowedRe = /\.(jpg|jpeg|png|webp|gif|bmp|heic|mp4|mov|m4v|avi|webm|mkv)$/i;
  const files = Array.from(rawFiles).filter(f => allowedRe.test(f.name || ""));
  if (!files.length) {
    showToast("Format media tidak didukung.", "error");
    return;
  }

  const dz = document.getElementById("remote-dropzone");
  const dzLabel = document.getElementById("dropzone-label");
  const dzSub = document.getElementById("dropzone-sub");
  const icoUp = document.getElementById("dropzone-icon-upload");
  const icoHg = document.getElementById("dropzone-icon-hourglass");
  const folderBtn = document.getElementById("btn-pick-folder-device");
  const dateVal = document.getElementById("input-date")?.value || state.selectedDate || getTodayWIT();

  const setUploadingUI = (active) => {
    if (dz) dz.classList.toggle("is-uploading", active);
    if (icoUp) icoUp.style.display = active ? "none" : "block";
    if (icoHg) icoHg.style.display = active ? "block" : "none";
    if (dzLabel) dzLabel.textContent = active ? `Mengunggah ${files.length} media...` : "Unggah Media";
    if (dzSub) dzSub.textContent = active ? "Mohon tunggu" : "JPG, PNG, WEBP, GIF, MP4, MOV";
    if (folderBtn) folderBtn.disabled = active;
  };

  const formData = new FormData();
  formData.append("date", dateVal);
  files.forEach(f => formData.append("files", f));

  setUploadingUI(true);

  try {
    const res = await fetch("/api/upload-media", {
      method: "POST",
      body: formData
    });
    const data = await res.json();
    setUploadingUI(false);

    if (!data.ok) {
      showToast(data.error || "Gagal mengunggah media.", "error");
      return;
    }

    document.getElementById("input-folder-path").value = data.folder_path;
    await scanFolder(true, true);

    const uploaded = data.uploaded_files || [];
    if (state.primaryType === "story") {
      if (uploaded.length) state.selectedMedia = [uploaded[0]];
    } else {
      uploaded.forEach(fn => {
        if (!state.selectedMedia.includes(fn) && state.selectedMedia.length < 10) {
          state.selectedMedia.push(fn);
        }
      });
    }
    updateDynamicTypeUI();
    renderMediaGrid();
    onEditorChange();
    showToast(`${uploaded.length} media diunggah.`, "success");
  } catch (_) {
    setUploadingUI(false);
    showToast("Gagal terhubung ke server.", "error");
  }
}

async function deleteMediaItem(e, filename) {
  e.stopPropagation();
  if (state.isReadOnlyDate) return;

  const folderPath = state.resolvedFolder || document.getElementById("input-folder-path")?.value?.trim() || "";
  try {
    await fetch("/api/delete-media", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder_path: folderPath, filename })
    });
  } catch (_) {}

  state.folderFiles = state.folderFiles.filter(f => f.name !== filename);
  state.selectedMedia = state.selectedMedia.filter(n => n !== filename);
  state.storyMedia = state.storyMedia.filter(n => n !== filename);
  if (state.carouselIdx >= state.selectedMedia.length) {
    state.carouselIdx = Math.max(0, state.selectedMedia.length - 1);
  }

  const statusEl = document.getElementById("folder-status-text");
  if (statusEl) {
    statusEl.innerHTML = `<strong>${state.folderFiles.length}</strong> media tersedia.`;
  }

  updateDynamicTypeUI();
  renderMediaGrid();
  renderStoryMediaGrid();
  onEditorChange();
}

function initServerDropzone() {
  const dz = document.getElementById("remote-dropzone");
  if (!dz) return;

  ["dragenter", "dragover"].forEach(ev => {
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!state.isReadOnlyDate) dz.classList.add("drag-over");
    });
  });

  ["dragleave", "drop"].forEach(ev => {
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.remove("drag-over");
    });
  });

  dz.addEventListener("drop", (e) => {
    if (state.isReadOnlyDate) return;
    const files = e.dataTransfer?.files;
    if (files && files.length) {
      handleRemoteMediaUpload({ target: { files } });
    }
  });
}

function renderEnvironmentPopover(data, unreachable = false) {
  const pop = document.getElementById("env-check-popover");
  const badge = document.getElementById("env-pop-badge");
  const list = document.getElementById("env-pop-list");
  if (!pop || !badge || !list) return;

  if (unreachable) {
    badge.textContent = "Terputus";
    badge.className = "env-pop-badge err";
    list.innerHTML = `
      <div class="env-pop-row"><span>Koneksi Server</span><strong class="env-err">Terputus</strong></div>
      <div class="env-pop-row"><span>Auto-Post</span><strong class="env-err">Tidak Siap</strong></div>
    `;
    pop.style.display = "block";
    return;
  }

  const c = data.checks || {};
  const ready = Boolean(data.auto_post_ready);
  badge.textContent = ready ? "Siap Auto-Post" : "Perlu Cek";
  badge.className = "env-pop-badge " + (ready ? "ok" : "warn");

  const row = (label, ok, okTxt = "Aktif", badTxt = "Belum Siap") =>
    `<div class="env-pop-row"><span>${label}</span><strong class="${ok ? "env-ok" : "env-warn"}">${ok ? okTxt : badTxt}</strong></div>`;

  list.innerHTML = [
    row("Koneksi Server", c.server, "Terhubung", "Terputus"),
    row("Scheduler", c.scheduler, "Aktif", "Nonaktif"),
    row("Penyimpanan", c.storage, "Siap", "Terkunci"),
    row("API Instagram", c.instagram_api, "Valid", "Belum Valid"),
    row("Status Auto-Post", ready, "Siap", "Belum Siap")
  ].join("");
  pop.style.display = "block";
}

async function checkServerHealth(deep = false) {
  const pill = document.getElementById("server-status-pill");
  const txt = document.getElementById("server-status-text");
  if (!pill || !txt) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const url = deep ? "/api/health?deep=1" : "/api/health";
    const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      pill.classList.remove("offline", "checking", "warn");
      if (data.auto_post_ready) {
        pill.classList.add("online");
        txt.textContent = "Server Online";
      } else {
        pill.classList.add("warn");
        txt.textContent = "Server Online";
      }
      return data;
    }
  } catch (_) {}

  pill.classList.remove("online", "checking", "warn");
  pill.classList.add("offline");
  txt.textContent = "Server Terputus";
  return null;
}

async function runEnvironmentCheck(e) {
  if (e) e.stopPropagation();
  const pill = document.getElementById("server-status-pill");
  const txt = document.getElementById("server-status-text");
  if (!pill || !txt) return;

  pill.classList.remove("online", "offline", "warn");
  pill.classList.add("checking");
  txt.textContent = "Sedang memeriksa environment...";

  const data = await checkServerHealth(true);
  if (data) {
    renderEnvironmentPopover(data, false);
  } else {
    renderEnvironmentPopover(null, true);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  initServerDropzone();
  checkServerHealth(false);
  setInterval(() => checkServerHealth(false), 25000);
});


// ================= V38: UI STYLE (DEFAULT / LIQUID GLASS + OPACITY SLIDER) & RESET =================
let uiStyleTimer = null;

function applyLiquidGlassOpacity(val) {
  const parsed = Number(val);
  const op = Math.max(1, Math.min(90, Number.isFinite(parsed) ? Math.round(parsed) : 35));
  // Real translucent glass curve: 1% -> 0.01 alpha, 35% -> 0.28 alpha, 90% -> 0.86 alpha
  const realAlpha = Math.max(0.01, Math.min(0.9, (op / 100) * 0.85)).toFixed(3);
  const inputAlpha = Math.max(0.01, Math.min(0.8, (op / 100) * 0.62)).toFixed(3);
  const blurPx = Math.round(14 + (1 - op / 100) * 14);

  const root = document.documentElement;
  root.style.setProperty("--lg-alpha", realAlpha);
  root.style.setProperty("--lg-input-alpha", inputAlpha);
  root.style.setProperty("--lg-blur", `${blurPx}px`);

  const slider = document.getElementById("cfg-lg-opacity");
  const label = document.getElementById("cfg-lg-opacity-val");
  if (slider) slider.value = String(op);
  if (label) label.textContent = `${op}%`;
}

function onLiquidGlassOpacityInput(val) {
  const parsed = Number(val);
  const op = Math.max(1, Math.min(90, Number.isFinite(parsed) ? Math.round(parsed) : 35));
  applyLiquidGlassOpacity(op);
  localStorage.setItem("bmkg_ig_lg_opacity", String(op));
  state.config.liquid_glass_opacity = op;
}

async function saveLiquidGlassOpacity(val) {
  const parsed = Number(val);
  const op = Math.max(1, Math.min(90, Number.isFinite(parsed) ? Math.round(parsed) : 35));
  onLiquidGlassOpacityInput(op);
  try {
    await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ liquid_glass_opacity: op })
    });
  } catch (_) {}
}

function applyUiStyle(styleName, animate = false) {
  const st = styleName === "liquid_glass" ? "liquid_glass" : "default";
  const root = document.documentElement;
  if (animate) {
    root.classList.add("ui-style-transitioning");
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        root.setAttribute("data-ui-style", st);
      });
    });
    if (uiStyleTimer) clearTimeout(uiStyleTimer);
    uiStyleTimer = setTimeout(() => {
      root.classList.remove("ui-style-transitioning");
    }, 680);
  } else {
    root.setAttribute("data-ui-style", st);
  }
  updateUiStylePickerUI(st);
}

function updateUiStylePickerUI(styleName) {
  const picker = document.getElementById("cfg-ui-style-picker");
  if (picker) {
    picker.querySelectorAll(".theme-style-opt").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.style === styleName);
    });
  }
  const opWrap = document.getElementById("lg-opacity-control");
  if (opWrap) {
    opWrap.classList.toggle("open", styleName === "liquid_glass");
  }
}

async function selectUiStyle(styleName) {
  const st = styleName === "liquid_glass" ? "liquid_glass" : "default";
  const current = document.documentElement.getAttribute("data-ui-style") || "default";
  applyUiStyle(st, current !== st);
  localStorage.setItem("bmkg_ig_ui_style", st);
  state.config.ui_style = st;
  try {
    await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ui_style: st })
    });
  } catch (_) {}
}

let resetCountdownTimer = null;

function openResetConfigModal() {
  const modal = document.getElementById("modal-reset-config");
  const step1 = document.getElementById("reset-step-1");
  const step2 = document.getElementById("reset-step-2");
  const listEl = document.getElementById("reset-items-list");
  if (!modal || !step1 || !step2 || !listEl) return;

  if (resetCountdownTimer) {
    clearInterval(resetCountdownTimer);
    resetCountdownTimer = null;
  }

  const c = state.config || {};
  const recorded = [];
  if (c.api_username || c.ig_user_id) recorded.push("Username API / Instagram Account ID");
  if (c.api_key) recorded.push("Access Token Instagram");
  if (c.token_expires_at) recorded.push("Tanggal Kedaluwarsa Token");
  if (c.telegram_enabled) recorded.push("Status Reminder Telegram (Aktif)");
  if (c.telegram_bot_token) recorded.push("Bot Token Telegram");
  if (c.telegram_chat_id) recorded.push("Chat ID Telegram");
  if (c.ig_display_handle && c.ig_display_handle !== "stageof.saumlaki") recorded.push("Username Tampilan Preview");
  if (c.ui_style && c.ui_style !== "default") recorded.push("Preferensi Tema (Liquid Glass)");

  if (!recorded.length) {
    recorded.push("Seluruh preferensi konfigurasi default");
  }

  listEl.innerHTML = recorded.map(item => `<li>${escapeHtml(item)}</li>`).join("");
  step1.style.display = "block";
  step2.style.display = "none";
  modal.style.display = "flex";
}

function closeResetConfigModal() {
  const modal = document.getElementById("modal-reset-config");
  if (modal) modal.style.display = "none";
  if (resetCountdownTimer) {
    clearInterval(resetCountdownTimer);
    resetCountdownTimer = null;
  }
}

function proceedResetStep2() {
  const step1 = document.getElementById("reset-step-1");
  const step2 = document.getElementById("reset-step-2");
  const btnFinal = document.getElementById("btn-confirm-reset-final");
  if (!step1 || !step2 || !btnFinal) return;

  step1.style.display = "none";
  step2.style.display = "block";

  let sec = 3;
  btnFinal.disabled = true;
  btnFinal.textContent = `Ya (${sec}s)`;

  if (resetCountdownTimer) clearInterval(resetCountdownTimer);
  resetCountdownTimer = setInterval(() => {
    sec -= 1;
    if (sec <= 0) {
      clearInterval(resetCountdownTimer);
      resetCountdownTimer = null;
      btnFinal.disabled = false;
      btnFinal.textContent = "Ya";
    } else {
      btnFinal.textContent = `Ya (${sec}s)`;
    }
  }, 1000);
}

async function executeResetConfig() {
  const btnFinal = document.getElementById("btn-confirm-reset-final");
  if (btnFinal) {
    btnFinal.disabled = true;
    btnFinal.textContent = "Mereset...";
  }
  try {
    const res = await fetch("/api/config/reset", { method: "POST" });
    const data = await res.json();
    if (data.ok) {
      state.config = data.config;
      localStorage.setItem("bmkg_ig_ui_style", "default");
      localStorage.setItem("bmkg_ig_lg_opacity", "35");
      localStorage.setItem("bmkg_ig_palette", "default");
      applyLiquidGlassOpacity(35);
      applyColorPalette("default", true);
      applyUiStyle("default", true);
      populateConfigForm();
      updateSidebarApiStatus();
      closeResetConfigModal();
      showToast("Konfigurasi berhasil direset.", "success");
    } else {
      showToast(data.error || "Gagal mereset konfigurasi.", "error");
      closeResetConfigModal();
    }
  } catch (_) {
    showToast("Gagal terhubung ke server.", "error");
    closeResetConfigModal();
  }
}


// ================= V39: BMKG COLOR PALETTE SWITCHER =================
let paletteTimer = null;

function applyColorPalette(paletteName, animate = false) {
  const pal = paletteName || "default";
  const root = document.documentElement;
  if (animate) {
    root.classList.add("ui-style-transitioning");
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (pal === "default") root.removeAttribute("data-palette");
        else root.setAttribute("data-palette", pal);
      });
    });
    if (paletteTimer) clearTimeout(paletteTimer);
    paletteTimer = setTimeout(() => {
      root.classList.remove("ui-style-transitioning");
    }, 680);
  } else {
    if (pal === "default") root.removeAttribute("data-palette");
    else root.setAttribute("data-palette", pal);
  }
  updateColorPalettePickerUI(pal);
}

function updateColorPalettePickerUI(paletteName) {
  const picker = document.getElementById("cfg-color-palette-picker");
  if (!picker) return;
  picker.querySelectorAll(".pal-swatch").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.palette === paletteName);
  });
}

async function selectColorPalette(paletteName) {
  const pal = paletteName || "default";
  const current = document.documentElement.getAttribute("data-palette") || "default";
  applyColorPalette(pal, current !== pal);
  localStorage.setItem("bmkg_ig_palette", pal);
  state.config.color_palette = pal;
  try {
    await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ color_palette: pal })
    });
  } catch (_) {}
}
