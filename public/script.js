const API = "/api";
const TOKEN_KEY = "campusconnect_token";
const USER_KEY = "campusconnect_user";

function getStoredValue(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function setStoredValue(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}
function removeStoredValue(key) {
  try { localStorage.removeItem(key); } catch {}
}

let currentUser = null;
let authToken = getStoredValue(TOKEN_KEY) || null;
let cachedSubjects = [];
let studentPage = 1;
let recordsPage = 1;
let auditPage = 1;
let markRosterState = [];
let markSessionExists = false;
let rectifyRosterState = [];
let rectifySessionExists = false;
let resetPreviewValid = false;

const SUBJECT_ICONS = {
  DSA: "⑂",
  DBMS: "⛁",
  OS: "⚙",
  CN: "⇄",
  SE: "✎"
};

const $ = id => document.getElementById(id);

function todayIsoDate() {
  const now = new Date();
  const tzOffset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - tzOffset).toISOString().slice(0, 10);
}

async function request(endpoint, options = {}) {
  const response = await fetch(API + endpoint, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(options.headers || {})
    }
  });

  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { throw new Error("The server returned an invalid response."); }

  if (!response.ok) {
    if (response.status === 401 && authToken && endpoint !== "/login") {
      clearSessionState(endpoint === "/me" ? "" : "Your session expired. Please sign in again.");
    }
    const err = new Error(data.message || `Request failed (${response.status})`);
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data;
}

function notify(text) {
  const toast = $("toast");
  toast.textContent = text;
  toast.classList.add("show");
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => toast.classList.remove("show"), 3400);
}

function message(text, type = "error") {
  $("authMessage").textContent = text;
  $("authMessage").className = `message ${text ? type : ""}`;
}

const resendVerificationButton = document.createElement("button");
resendVerificationButton.type = "button";
resendVerificationButton.className = "button secondary-button";
resendVerificationButton.textContent = "Resend verification email";
resendVerificationButton.hidden = true;
$("authMessage").insertAdjacentElement("afterend", resendVerificationButton);

resendVerificationButton.addEventListener("click", async () => {
  try {
    const email = $("email").value.trim();
    if (!email) throw new Error("Enter your email address first.");
    const result = await request("/resend-verification", {
      method: "POST",
      body: JSON.stringify({ email })
    });
    message(result.message, "success");
  } catch (error) {
    message(error.message);
  }
});

function setAuthMode(mode) {
  const register = mode === "register";
  $("loginForm").classList.toggle("hidden", register);
  $("registerForm").classList.toggle("hidden", !register);
  $("loginTab").classList.toggle("active", !register);
  $("registerTab").classList.toggle("active", register);
  $("authTitle").textContent = register ? "Create your account" : "Welcome back";
  $("authSubtitle").textContent = register
    ? "Join your campus community in a few steps."
    : "Enter your details to access your account.";
  resendVerificationButton.hidden = true;
  message("");
}

$("loginTab").addEventListener("click", () => setAuthMode("login"));
$("registerTab").addEventListener("click", () => setAuthMode("register"));

function updateNavigation() {
  const link = $("navLogin");
  if (currentUser) {
    link.innerHTML = "Dashboard <span>↗</span>";
    link.setAttribute("href", "#dashboard");
  } else {
    link.innerHTML = "Login <span>↗</span>";
    link.setAttribute("href", "#login");
  }
}

$("navLogin").addEventListener("click", event => {
  event.preventDefault();
  $("mainNav").classList.remove("open");
  if (currentUser) {
    $("dashboard").scrollIntoView({ behavior: "smooth" });
  } else {
    setAuthMode("login");
    $("login").scrollIntoView({ behavior: "smooth" });
    $("email").focus({ preventScroll: true });
  }
});

document.querySelectorAll('a[href="#login"]:not(#navLogin)').forEach(link => {
  link.addEventListener("click", event => {
    if (currentUser) {
      event.preventDefault();
      $("dashboard").scrollIntoView({ behavior: "smooth" });
    }
  });
});

$("menuToggle").addEventListener("click", () => $("mainNav").classList.toggle("open"));
document.querySelectorAll("#mainNav a:not(#navLogin)").forEach(link => {
  link.addEventListener("click", () => $("mainNav").classList.remove("open"));
});

$("sidebarToggle")?.addEventListener("click", () => $("portalSidebar").classList.add("open"));
$("sidebarClose")?.addEventListener("click", () => $("portalSidebar").classList.remove("open"));

$("registerForm").addEventListener("submit", async event => {
  event.preventDefault();
  const button = $("registerForm").querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = "Creating account...";

  try {
    const registeredEmail = $("regEmail").value.trim();
    await request("/register", {
      method: "POST",
      body: JSON.stringify({
        name: $("regName").value.trim(),
        email: registeredEmail,
        password: $("regPassword").value
      })
    });

    $("registerForm").reset();
    setAuthMode("login");
    $("email").value = registeredEmail;
    message("Account created. Check your inbox and verify your email before signing in.", "success");
  } catch (error) {
    message(error.message);
  } finally {
    button.disabled = false;
    button.innerHTML = "Create account <span>→</span>";
  }
});

$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();
  const button = $("loginSubmit");
  button.disabled = true;
  button.textContent = "Signing in...";

  try {
    const data = await request("/login", {
      method: "POST",
      body: JSON.stringify({
        email: $("email").value.trim(),
        password: $("password").value
      })
    });

    if (!data.token || !data.user) {
      throw new Error("Login response is missing account information.");
    }

    authToken = data.token;
    currentUser = data.user;
    setStoredValue(TOKEN_KEY, authToken);
    setStoredValue(USER_KEY, JSON.stringify(currentUser));
    resendVerificationButton.hidden = true;
    message("");
    showDashboard();
    notify("Welcome to CampusConnect, " + currentUser.name + "!");
  } catch (error) {
    message(error.message);
    resendVerificationButton.hidden = !error.message.toLowerCase().includes("verify your email");
  } finally {
    button.disabled = false;
    button.innerHTML = 'Sign in to portal <span>→</span>';
  }
});

// ==================================================
// SHARED UI HELPERS
// ==================================================

function progressTone(pct) {
  if (pct >= 75) return "good";
  if (pct >= 50) return "warn";
  return "bad";
}

function makeProgressBar(pct) {
  const track = document.createElement("div");
  track.className = "progress-track";
  const fill = document.createElement("div");
  fill.className = `progress-fill ${progressTone(pct)}`;
  fill.style.width = `${Math.min(100, Math.max(0, Number(pct || 0)))}%`;
  track.append(fill);
  return track;
}

function makeStatusPill(text, variant) {
  const span = document.createElement("span");
  span.className = `status-pill ${variant}`;
  span.textContent = text;
  return span;
}

function makeTagChip(text, cls = "") {
  const span = document.createElement("span");
  span.className = `tag-chip ${cls}`.trim();
  span.textContent = text;
  return span;
}

function renderSubjectCheckboxes(container, selectedIds = null, defaultAll = true) {
  if (!container) return;
  container.replaceChildren();
  const selectedSet = selectedIds ? new Set(selectedIds.map(Number)) : null;
  cachedSubjects.forEach(s => {
    const label = document.createElement("label");
    label.className = "subject-check-pill";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = String(s.id);
    cb.checked = selectedSet ? selectedSet.has(Number(s.id)) : defaultAll;
    label.append(cb, document.createTextNode(` ${s.code}`));
    container.append(label);
  });
}

function getCheckedSubjectIds(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked')).map(cb => Number(cb.value));
}

function switchPortalView(viewId) {
  $("portalSidebar")?.classList.remove("open");
  const isAdmin = currentUser?.role === "admin";
  const navContainer = isAdmin ? $("adminNav") : $("studentNav");
  navContainer.querySelectorAll(".sidebar-link").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.view === viewId);
  });

  const viewsRoot = isAdmin ? $("adminViews") : $("studentViews");
  viewsRoot.querySelectorAll(".portal-view").forEach(sec => {
    sec.classList.toggle("hidden", sec.id !== `view-${viewId}`);
  });

  if (isAdmin) {
    if (viewId === "admin-overview") loadAdminOverview();
    else if (viewId === "admin-students") loadAdminStudents();
    else if (viewId === "admin-subjects") loadAdminSubjects();
    else if (viewId === "admin-enrollments") loadAdminEnrollments();
    else if (viewId === "admin-attendance") loadMarkRoster();
    else if (viewId === "admin-history") loadAdminRecords();
    else if (viewId === "admin-reset") initResetAndRectifyView();
    else if (viewId === "admin-notices") loadAdminNotices();
    else if (viewId === "admin-events") loadAdminEvents();
    else if (viewId === "admin-reports") loadAdminReports();
    else if (viewId === "admin-audit") loadAdminAuditLogs();
    else if (viewId === "admin-profile") loadAdminProfile();
  } else {
    if (viewId === "student-overview") loadStudentOverview();
    else if (viewId === "student-subjects") loadStudentSubjects();
    else if (viewId === "student-history") loadStudentHistory();
    else if (viewId === "student-notices") loadStudentNotices();
    else if (viewId === "student-events") loadStudentEvents();
    else if (viewId === "student-profile") loadStudentProfile();
  }
}

document.querySelectorAll(".sidebar-link").forEach(btn => {
  btn.addEventListener("click", () => switchPortalView(btn.dataset.view));
});

function showDashboard(shouldScroll = true) {
  if (!authToken || !currentUser) {
    clearSessionState();
    return;
  }

  const isAdmin = currentUser.role === "admin";
  $("login").classList.add("hidden");
  $("dashboard").classList.remove("hidden");
  $("welcomeText").textContent = "Welcome, " + currentUser.name;
  $("profileSubtitle").textContent = `Signed in as ${currentUser.email} · Role: ${currentUser.role} · ID: #${currentUser.id}`;
  $("sidebarRoleBadge").textContent = isAdmin ? "Administrator" : "Student Portal";

  $("adminNav").classList.toggle("hidden", !isAdmin);
  $("studentNav").classList.toggle("hidden", isAdmin);
  $("adminViews").classList.toggle("hidden", !isAdmin);
  $("studentViews").classList.toggle("hidden", isAdmin);

  updateNavigation();
  if (shouldScroll) {
    $("dashboard").scrollIntoView({ behavior: "smooth" });
  }

  const today = todayIsoDate();
  if (isAdmin) {
    if (!$("markDateInput").value) $("markDateInput").value = today;
    if (!$("rectifyDateInput").value) $("rectifyDateInput").value = today;
    if (!$("resetDateInput").value) $("resetDateInput").value = today;
    if (!$("noticePubDate").value) $("noticePubDate").value = today;
  }

  loadInitialPortalData();
}

async function loadInitialPortalData() {
  try {
    await populateSubjectDropdowns();
  } catch {}
  switchPortalView(currentUser.role === "admin" ? "admin-overview" : "student-overview");
}

$("refreshPortalButton")?.addEventListener("click", () => {
  const isAdmin = currentUser?.role === "admin";
  const activeBtn = (isAdmin ? $("adminNav") : $("studentNav")).querySelector(".sidebar-link.active");
  populateSubjectDropdowns().finally(() => {
    switchPortalView(activeBtn ? activeBtn.dataset.view : (isAdmin ? "admin-overview" : "student-overview"));
  });
});

async function populateSubjectDropdowns() {
  const data = await request("/subjects");
  cachedSubjects = data.subjects || [];

  const filterSelects = [
    "studentSubjectFilter",
    "recordsSubjectFilter",
    "reportsSubjectFilter",
    "stuHistorySubjectFilter",
    "adminNoticeSubjectFilter",
    "stuNoticeSubjectFilter"
  ];
  for (const id of filterSelects) {
    const sel = $(id);
    if (!sel) continue;
    const prev = sel.value;
    sel.replaceChildren(new Option("All Subjects", ""));
    cachedSubjects.forEach(s => sel.add(new Option(`${s.code} — ${s.name}`, String(s.id))));
    if (prev) sel.value = prev;
  }

  const requiredSelects = ["markSubjectSelect", "enrollSubjectSelect", "rectifySubjectSelect", "resetSubjectSelect"];
  for (const id of requiredSelects) {
    const sel = $(id);
    if (!sel) continue;
    const prev = sel.value;
    sel.replaceChildren();
    cachedSubjects.forEach(s => sel.add(new Option(`${s.code} — ${s.name}`, String(s.id))));
    if (prev && cachedSubjects.some(s => String(s.id) === prev)) {
      sel.value = prev;
    } else if (cachedSubjects.length > 0) {
      sel.value = String(cachedSubjects[0].id);
    }
  }

  renderSubjectCheckboxes($("newStudentSubjectsGrid"), null, true);
  renderSubjectCheckboxes($("noticeSubjectsCheckboxes"), null, false);
  renderSubjectCheckboxes($("eventSubjectsCheckboxes"), null, false);
}

// ==================================================
// ADMIN OVERVIEW
// ==================================================

async function loadAdminOverview() {
  try {
    const [sumData, noticesData, eventsData] = await Promise.all([
      request("/admin/attendance/summary"),
      request("/notices"),
      request("/events?status=upcoming")
    ]);
    const o = sumData.overview;
    $("kpiTotalStudents").textContent = String(o.total_students);
    $("kpiTotalSubjects").textContent = String(o.total_subjects);
    $("kpiTotalEnrollmentsMeta").textContent = `${o.total_enrollments} active enrollments`;
    $("kpiTotalSessions").textContent = String(o.total_sessions);
    $("kpiTodayAttendance").textContent = o.today_records ? `${o.today_percentage}%` : "0%";
    $("kpiTodayMeta").textContent = o.today_records
      ? `${o.today_present}/${o.today_records} present (${o.today_subjects_marked} subjects)`
      : `No records on ${o.today_date}`;
    $("kpiAvgAttendance").textContent = o.total_records ? `${o.average_attendance_percentage}%` : "0%";
    $("kpiLowAttendanceMeta").textContent = o.low_attendance_count
      ? `${o.low_attendance_count} student(s) below 75%`
      : "No students below 75%";

    const subjBox = $("adminOverviewSubjects");
    subjBox.replaceChildren();
    if (!sumData.subjects.length) {
      subjBox.textContent = "No subjects configured.";
    } else {
      sumData.subjects.forEach(s => {
        const item = document.createElement("div");
        item.className = "progress-item";
        const top = document.createElement("div");
        top.className = "progress-item-top";
        const left = document.createElement("span");
        left.textContent = `${SUBJECT_ICONS[s.code] || "◫"} ${s.code} — ${s.name} (${s.enrolled_students} students)`;
        const right = document.createElement("span");
        right.textContent = s.total_records ? `${s.attendance_percentage}% (${s.sessions_count} sessions)` : "No sessions yet";
        top.append(left, right);
        item.append(top, makeProgressBar(s.attendance_percentage));
        subjBox.append(item);
      });
    }

    renderTrendChart($("adminTrendChart"), sumData.trends || []);
    renderNoticesList($("adminOverviewNotices"), (noticesData.notices || []).slice(0, 3), false);
    renderEventsList($("adminOverviewEvents"), (eventsData.events || []).slice(0, 3), false);

    const auditBox = $("adminOverviewAudit");
    auditBox.replaceChildren();
    const recentAudit = sumData.recent_audit || [];
    if (!recentAudit.length) {
      auditBox.textContent = "No administrative actions logged yet.";
    } else {
      recentAudit.forEach(a => {
        const row = document.createElement("div");
        row.className = "record";
        const strong = document.createElement("strong");
        strong.textContent = `${a.action} · ${a.entity_type} #${a.entity_id || "-"}`;
        const p = document.createElement("p");
        p.textContent = a.details || "";
        const sm = document.createElement("small");
        sm.textContent = `${a.actor_name || "Admin"} · ${a.created_at}`;
        row.append(strong, p, sm);
        auditBox.append(row);
      });
    }
  } catch (err) {
    $("adminOverviewSubjects").textContent = err.message || "Unable to load overview.";
  }
}

function renderTrendChart(container, trends) {
  container.replaceChildren();
  if (!trends.length) {
    container.textContent = "No attendance sessions recorded yet. Use Attendance to record a session.";
    return;
  }

  const width = 460;
  const height = 180;
  const barGap = 12;
  const barWidth = Math.max(18, Math.floor((width - 40) / trends.length) - barGap);
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "190");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Recent attendance session percentages");

  trends.forEach((t, idx) => {
    const pct = Number(t.attendance_percentage || 0);
    const barH = Math.max(6, Math.round((pct / 100) * 115));
    const x = 24 + idx * (barWidth + barGap);
    const y = 135 - barH;

    const rect = document.createElementNS(svgNS, "rect");
    rect.setAttribute("x", String(x));
    rect.setAttribute("y", String(y));
    rect.setAttribute("width", String(barWidth));
    rect.setAttribute("height", String(barH));
    rect.setAttribute("rx", "5");
    rect.setAttribute("fill", pct >= 75 ? "#16a37a" : pct >= 50 ? "#d97706" : "#d64c5c");

    const pctText = document.createElementNS(svgNS, "text");
    pctText.setAttribute("x", String(x + barWidth / 2));
    pctText.setAttribute("y", String(y - 5));
    pctText.setAttribute("text-anchor", "middle");
    pctText.setAttribute("font-size", "10");
    pctText.setAttribute("fill", "#27324a");
    pctText.textContent = `${pct}%`;

    const lblText = document.createElementNS(svgNS, "text");
    lblText.setAttribute("x", String(x + barWidth / 2));
    lblText.setAttribute("y", "153");
    lblText.setAttribute("text-anchor", "middle");
    lblText.setAttribute("font-size", "9");
    lblText.setAttribute("fill", "#64748b");
    lblText.textContent = t.subject_code;

    const dateText = document.createElementNS(svgNS, "text");
    dateText.setAttribute("x", String(x + barWidth / 2));
    dateText.setAttribute("y", "166");
    dateText.setAttribute("text-anchor", "middle");
    dateText.setAttribute("font-size", "8");
    dateText.setAttribute("fill", "#94a3b8");
    dateText.textContent = t.date.slice(5);

    svg.append(rect, pctText, lblText, dateText);
  });

  container.append(svg);
}

// ==================================================
// ADMIN STUDENTS
// ==================================================

$("toggleAddStudentBtn")?.addEventListener("click", () => {
  $("createStudentForm").classList.toggle("hidden");
});

$("studentSearchInput")?.addEventListener("input", () => { studentPage = 1; loadAdminStudents(); });
$("studentSubjectFilter")?.addEventListener("change", () => { studentPage = 1; loadAdminStudents(); });
$("studentAttendanceFilter")?.addEventListener("change", () => { studentPage = 1; loadAdminStudents(); });

async function loadAdminStudents() {
  const tbody = $("studentTableBody");
  try {
    const params = new URLSearchParams({
      page: String(studentPage),
      limit: "10",
      search: $("studentSearchInput")?.value.trim() || "",
      subject_id: $("studentSubjectFilter")?.value || "",
      attendance_filter: $("studentAttendanceFilter")?.value || "all"
    });
    const data = await request(`/admin/students?${params.toString()}`);
    tbody.replaceChildren();

    if (!data.students.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 7;
      td.textContent = "No students match the selected filters.";
      tr.append(td);
      tbody.append(tr);
    } else {
      data.students.forEach(s => {
        const tr = document.createElement("tr");

        const tdId = document.createElement("td");
        tdId.textContent = `#${s.id}`;
        const tdName = document.createElement("td");
        tdName.textContent = s.name;
        const tdEmail = document.createElement("td");
        tdEmail.textContent = s.email;

        const tdStatus = document.createElement("td");
        tdStatus.append(makeStatusPill(s.email_verified ? "Verified" : "Unverified", s.email_verified ? "verified" : "warning"));

        const tdSubj = document.createElement("td");
        const codes = (s.subject_ids || [])
          .map(sid => cachedSubjects.find(cs => Number(cs.id) === Number(sid))?.code)
          .filter(Boolean);
        tdSubj.textContent = codes.length ? codes.join(", ") : `${s.enrolled_subjects_count} subjects`;

        const tdAtt = document.createElement("td");
        if (s.total_classes === 0) {
          tdAtt.append(makeStatusPill("No classes", "neutral"));
        } else {
          const variant = s.attendance_percentage >= 75 ? "present" : "absent";
          tdAtt.append(makeStatusPill(`${s.attendance_percentage}% (${s.present_count}/${s.total_classes})`, variant));
        }

        const tdAct = document.createElement("td");
        const actions = document.createElement("div");
        actions.className = "action-links";

        const viewBtn = document.createElement("button");
        viewBtn.type = "button";
        viewBtn.className = "mini-btn";
        viewBtn.textContent = "Attendance";
        viewBtn.onclick = () => openStudentAttendanceModal(s);

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "mini-btn";
        editBtn.textContent = "Edit";
        editBtn.onclick = () => openEditStudentModal(s);

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "mini-btn danger";
        delBtn.textContent = "Delete";
        delBtn.onclick = () => deleteStudent(s.id, s.name);

        actions.append(viewBtn, editBtn, delBtn);
        tdAct.append(actions);
        tr.append(tdId, tdName, tdEmail, tdStatus, tdSubj, tdAtt, tdAct);
        tbody.append(tr);
      });
    }

    renderPaginationBar($("studentPagination"), data.pagination, p => {
      studentPage = p;
      loadAdminStudents();
    }, "students");
  } catch (err) {
    tbody.replaceChildren();
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 7;
    td.textContent = err.message || "Unable to load students.";
    tr.append(td);
    tbody.append(tr);
  }
}

function renderPaginationBar(bar, p, onPage, label = "items") {
  if (!bar || !p) return;
  bar.replaceChildren();
  const info = document.createElement("span");
  info.textContent = `Page ${p.page} of ${p.totalPages} (${p.total} ${label})`;

  const btns = document.createElement("div");
  btns.className = "btn-group";
  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "mini-btn";
  prev.textContent = "← Previous";
  prev.disabled = p.page <= 1;
  prev.onclick = () => onPage(p.page - 1);

  const next = document.createElement("button");
  next.type = "button";
  next.className = "mini-btn";
  next.textContent = "Next →";
  next.disabled = p.page >= p.totalPages;
  next.onclick = () => onPage(p.page + 1);

  btns.append(prev, next);
  bar.append(info, btns);
}

$("createStudentForm").addEventListener("submit", async event => {
  event.preventDefault();
  const rawPass = $("newStudentPassword").value;
  if (rawPass && rawPass.length < 8) {
    notify("Custom password must be at least 8 characters (or leave blank for default 123456789).");
    return;
  }

  const button = $("createStudentForm").querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = "Adding student...";
  try {
    const payload = {
      name: $("newStudentName").value.trim(),
      email: $("newStudentEmail").value.trim(),
      send_verification: $("newStudentSendVerify").checked,
      subject_ids: getCheckedSubjectIds($("newStudentSubjectsGrid"))
    };
    if (rawPass) payload.password = rawPass;

    const result = await request("/admin/students", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    $("createStudentForm").reset();
    renderSubjectCheckboxes($("newStudentSubjectsGrid"), null, true);
    $("createStudentForm").classList.add("hidden");
    await populateSubjectDropdowns();
    await loadAdminStudents();
    notify(result.message);
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Add student →";
  }
});

async function deleteStudent(id, name) {
  if (!confirm(`Delete student ${name} (#${id}) and all of their attendance records?`)) return;
  try {
    await request(`/admin/students/${id}`, { method: "DELETE" });
    await populateSubjectDropdowns();
    await loadAdminStudents();
    notify("Student deleted.");
  } catch (error) {
    notify(error.message);
  }
}

// ---------- MODAL HELPERS ----------
function openModal(title, contentEl) {
  $("modalTitle").textContent = title;
  $("modalBody").replaceChildren(contentEl);
  $("portalModal").classList.remove("hidden");
}
function closeModal() {
  $("portalModal").classList.add("hidden");
}
$("modalCloseBtn")?.addEventListener("click", closeModal);
$("portalModal")?.addEventListener("click", e => {
  if (e.target === $("portalModal")) closeModal();
});

function openEditStudentModal(student) {
  const form = document.createElement("form");
  const lblName = document.createElement("label"); lblName.textContent = "Full Name";
  const inName = document.createElement("input"); inName.value = student.name; inName.required = true;

  const lblEmail = document.createElement("label"); lblEmail.textContent = "Email Address";
  const inEmail = document.createElement("input"); inEmail.type = "email"; inEmail.value = student.email; inEmail.required = true;

  const lblPass = document.createElement("label"); lblPass.textContent = "Set Custom Password (optional, 8+ chars)";
  const inPass = document.createElement("input"); inPass.type = "password"; inPass.placeholder = "Leave blank to keep existing password";

  const lblSubj = document.createElement("label"); lblSubj.textContent = "Subject Enrollments";
  const subjGrid = document.createElement("div");
  subjGrid.className = "checkbox-grid";
  subjGrid.style.marginBottom = "12px";
  renderSubjectCheckboxes(subjGrid, student.subject_ids || [], false);

  const lblVer = document.createElement("label"); lblVer.className = "checkbox-inline";
  const inVer = document.createElement("input"); inVer.type = "checkbox"; inVer.checked = Boolean(student.email_verified);
  lblVer.append(inVer, document.createTextNode(" Email verified (active account)"));

  const saveBtn = document.createElement("button");
  saveBtn.type = "submit";
  saveBtn.className = "button primary-button full-button";
  saveBtn.textContent = "Save Changes →";

  form.append(lblName, inName, lblEmail, inEmail, lblPass, inPass, lblSubj, subjGrid, lblVer, saveBtn);
  form.addEventListener("submit", async e => {
    e.preventDefault();
    if (inPass.value && inPass.value.length < 8) {
      notify("Password must be at least 8 characters.");
      return;
    }
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";
    try {
      const payload = {
        name: inName.value.trim(),
        email: inEmail.value.trim(),
        email_verified: inVer.checked,
        subject_ids: getCheckedSubjectIds(subjGrid)
      };
      if (inPass.value) payload.password = inPass.value;
      await request(`/admin/students/${student.id}`, {
        method: "PUT",
        body: JSON.stringify(payload)
      });
      closeModal();
      await populateSubjectDropdowns();
      await loadAdminStudents();
      notify("Student updated.");
    } catch (err) {
      notify(err.message);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save Changes →";
    }
  });
  openModal(`Edit Student #${student.id}`, form);
}

async function openStudentAttendanceModal(student) {
  const wrap = document.createElement("div");
  wrap.textContent = "Loading attendance records...";
  openModal(`Attendance — ${student.name} (#${student.id})`, wrap);
  try {
    const data = await request(`/admin/attendance?student_id=${student.id}&limit=100`);
    wrap.replaceChildren();
    if (!data.records.length) {
      wrap.textContent = "No attendance records found for this student.";
      return;
    }
    const tableWrap = document.createElement("div"); tableWrap.className = "table-wrap";
    const table = document.createElement("table"); table.className = "data-table";
    const thead = document.createElement("thead"); thead.innerHTML = "<tr><th>Date</th><th>Subject</th><th>Status</th></tr>";
    const tbody = document.createElement("tbody");
    data.records.forEach(r => {
      const tr = document.createElement("tr");
      const tdD = document.createElement("td"); tdD.textContent = r.date;
      const tdS = document.createElement("td"); tdS.textContent = `${r.subject_code} — ${r.subject_name}`;
      const tdSt = document.createElement("td"); tdSt.append(makeStatusPill(r.status, r.status === "Present" ? "present" : "absent"));
      tr.append(tdD, tdS, tdSt);
      tbody.append(tr);
    });
    table.append(thead, tbody);
    tableWrap.append(table);
    wrap.append(tableWrap);
  } catch (err) {
    wrap.textContent = err.message;
  }
}

// ==================================================
// ADMIN SUBJECTS & ENROLLMENT ROSTERS
// ==================================================

async function loadAdminSubjects() {
  const grid = $("adminSubjectsGrid");
  try {
    const data = await request("/subjects");
    cachedSubjects = data.subjects || [];
    grid.replaceChildren();

    if (!cachedSubjects.length) {
      grid.textContent = "No subjects created yet.";
      return;
    }

    cachedSubjects.forEach(s => {
      const card = document.createElement("article");
      card.className = "subject-card";

      const head = document.createElement("div");
      head.className = "subject-card-head";
      const code = document.createElement("span"); code.className = "subject-code";
      code.textContent = `${SUBJECT_ICONS[s.code] || "◫"} ${s.code}`;
      const pct = document.createElement("strong");
      pct.textContent = s.total_records ? `${s.attendance_percentage}%` : "—";
      head.append(code, pct);

      const title = document.createElement("h4"); title.textContent = s.name;
      const desc = document.createElement("p"); desc.className = "muted-sub";
      desc.textContent = s.description || "Core campus subject";

      const row = document.createElement("div");
      row.className = "subject-stats-row";
      const enr = document.createElement("span"); enr.textContent = `${s.enrolled_students} students`;
      const ses = document.createElement("span"); ses.textContent = `${s.sessions_count} sessions`;
      row.append(enr, ses);

      const manageBtn = document.createElement("button");
      manageBtn.type = "button";
      manageBtn.className = "mini-btn";
      manageBtn.style.marginTop = "10px";
      manageBtn.textContent = "Manage Roster →";
      manageBtn.onclick = () => {
        $("enrollSubjectSelect").value = String(s.id);
        switchPortalView("admin-enrollments");
      };

      card.append(head, title, desc, makeProgressBar(s.attendance_percentage), row, manageBtn);
      grid.append(card);
    });
  } catch (err) {
    grid.textContent = err.message || "Unable to load subjects.";
  }
}

$("createSubjectForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("createSubjectForm").querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Creating...";
  try {
    const res = await request("/subjects", {
      method: "POST",
      body: JSON.stringify({
        code: $("newSubjectCode").value.trim().toUpperCase(),
        name: $("newSubjectName").value.trim(),
        description: $("newSubjectDesc").value.trim(),
        enroll_all: Boolean($("newSubjectEnrollAll")?.checked)
      })
    });
    $("createSubjectForm").reset();
    $("newSubjectEnrollAll").checked = true;
    await populateSubjectDropdowns();
    await loadAdminSubjects();
    notify(res.message || "Subject created.");
  } catch (err) {
    notify(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Create subject →";
  }
});

let enrollAvailableIds = [];
$("enrollSubjectSelect")?.addEventListener("change", loadAdminEnrollments);
$("reloadEnrollRosterBtn")?.addEventListener("click", loadAdminEnrollments);
$("enrollSearchInput")?.addEventListener("input", loadAdminEnrollments);

async function loadAdminEnrollments() {
  const subjectId = $("enrollSubjectSelect")?.value;
  if (!subjectId) return;
  const search = $("enrollSearchInput")?.value.trim() || "";
  try {
    const data = await request(`/admin/subjects/${subjectId}/roster?search=${encodeURIComponent(search)}`);
    $("enrolledCountBadge").textContent = String(data.enrolled.length);
    $("availableCountBadge").textContent = String(data.available.length);
    enrollAvailableIds = data.available.map(s => s.id);

    const enrolledBox = $("enrolledStudentsList");
    enrolledBox.replaceChildren();
    if (!data.enrolled.length) {
      enrolledBox.textContent = "No enrolled students match this filter.";
    } else {
      data.enrolled.forEach(st => {
        const row = document.createElement("div"); row.className = "roster-student-row";
        const info = document.createElement("div");
        const strong = document.createElement("strong"); strong.textContent = `#${st.id} ${st.name}`;
        const small = document.createElement("small"); small.textContent = st.email;
        info.append(strong, small);

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "mini-btn danger";
        rmBtn.textContent = "Remove";
        rmBtn.onclick = async () => {
          if (!confirm(`Remove ${st.name} from ${data.subject.code}? Historical attendance records will be preserved.`)) return;
          try {
            await request(`/admin/subjects/${subjectId}/enrollments/${st.id}`, { method: "DELETE" });
            notify(`Removed ${st.name} from ${data.subject.code}.`);
            await populateSubjectDropdowns();
            await loadAdminEnrollments();
          } catch (err) {
            notify(err.message);
          }
        };
        row.append(info, rmBtn);
        enrolledBox.append(row);
      });
    }

    const availBox = $("availableStudentsList");
    availBox.replaceChildren();
    if (!data.available.length) {
      availBox.textContent = "All matching students are already enrolled in this subject.";
    } else {
      data.available.forEach(st => {
        const row = document.createElement("div"); row.className = "roster-student-row";
        const info = document.createElement("div");
        const strong = document.createElement("strong"); strong.textContent = `#${st.id} ${st.name}`;
        const small = document.createElement("small"); small.textContent = st.email;
        info.append(strong, small);

        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "mini-btn";
        addBtn.textContent = "Enroll →";
        addBtn.onclick = async () => {
          try {
            await request(`/admin/subjects/${subjectId}/enroll`, {
              method: "POST",
              body: JSON.stringify({ student_id: st.id })
            });
            notify(`Enrolled ${st.name} in ${data.subject.code}.`);
            await populateSubjectDropdowns();
            await loadAdminEnrollments();
          } catch (err) {
            notify(err.message);
          }
        };
        row.append(info, addBtn);
        availBox.append(row);
      });
    }
  } catch (err) {
    $("enrolledStudentsList").textContent = err.message;
  }
}

$("enrollAllAvailableBtn")?.addEventListener("click", async () => {
  const subjectId = $("enrollSubjectSelect")?.value;
  if (!subjectId || !enrollAvailableIds.length) {
    notify("No available students to enroll.");
    return;
  }
  try {
    const res = await request(`/admin/subjects/${subjectId}/enroll`, {
      method: "POST",
      body: JSON.stringify({ student_ids: enrollAvailableIds })
    });
    notify(res.message);
    await populateSubjectDropdowns();
    await loadAdminEnrollments();
  } catch (err) {
    notify(err.message);
  }
});

// ==================================================
// ADMIN MARK ATTENDANCE (ROSTER)
// ==================================================

$("loadRosterBtn")?.addEventListener("click", loadMarkRoster);
$("markSubjectSelect")?.addEventListener("change", loadMarkRoster);
$("markDateInput")?.addEventListener("change", loadMarkRoster);

function updateMarkSummaryCounters() {
  const total = markRosterState.length;
  const present = markRosterState.filter(r => r.status === "Present").length;
  const absent = markRosterState.filter(r => r.status === "Absent").length;
  const pct = total ? Number(((present / total) * 100).toFixed(1)) : 0;
  $("markTotalCount").textContent = String(total);
  $("markPresentCount").textContent = String(present);
  $("markAbsentCount").textContent = String(absent);
  $("markSessionPct").textContent = `${pct}%`;
}

function renderMarkRosterTable() {
  const tbody = $("markRosterBody");
  tbody.replaceChildren();
  if (!markRosterState.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td"); td.colSpan = 5; td.textContent = "No students enrolled in this subject.";
    tr.append(td); tbody.append(tr);
    updateMarkSummaryCounters();
    return;
  }

  markRosterState.forEach((student, idx) => {
    const tr = document.createElement("tr");
    const tdId = document.createElement("td"); tdId.textContent = `#${student.student_id}`;
    const tdName = document.createElement("td"); tdName.textContent = student.student_name;
    const tdEmail = document.createElement("td"); tdEmail.textContent = student.student_email;

    const tdState = document.createElement("td");
    tdState.append(makeStatusPill(student.status, student.status === "Present" ? "present" : "absent"));

    const tdMark = document.createElement("td");
    const grp = document.createElement("div"); grp.className = "att-toggle-group";

    const btnP = document.createElement("button"); btnP.type = "button";
    btnP.className = `att-toggle-btn ${student.status === "Present" ? "active-present" : ""}`;
    btnP.textContent = "Present";
    btnP.onclick = () => { markRosterState[idx].status = "Present"; renderMarkRosterTable(); };

    const btnA = document.createElement("button"); btnA.type = "button";
    btnA.className = `att-toggle-btn ${student.status === "Absent" ? "active-absent" : ""}`;
    btnA.textContent = "Absent";
    btnA.onclick = () => { markRosterState[idx].status = "Absent"; renderMarkRosterTable(); };

    grp.append(btnP, btnA);
    tdMark.append(grp);
    tr.append(tdId, tdName, tdEmail, tdState, tdMark);
    tbody.append(tr);
  });

  updateMarkSummaryCounters();
}

async function loadMarkRoster() {
  const subjectId = $("markSubjectSelect")?.value;
  const date = $("markDateInput")?.value || todayIsoDate();
  $("markDateInput").value = date;
  if (!subjectId) return;

  const tbody = $("markRosterBody");
  try {
    const data = await request(`/admin/attendance?mode=roster&subject_id=${subjectId}&date=${date}`);
    markSessionExists = Boolean(data.session_exists);
    markRosterState = (data.roster || []).map(r => ({
      ...r,
      status: r.status === "Absent" ? "Absent" : "Present"
    }));

    const badge = $("markSessionBadge");
    if (markSessionExists) {
      badge.className = "status-pill warning";
      badge.textContent = `Already marked (${data.existing_count} records) — updates require confirmation`;
    } else {
      badge.className = "status-pill neutral";
      badge.textContent = "New session (review & confirm to save)";
    }

    renderMarkRosterTable();
  } catch (err) {
    tbody.replaceChildren();
    const tr = document.createElement("tr");
    const td = document.createElement("td"); td.colSpan = 5; td.textContent = err.message || "Unable to load roster.";
    tr.append(td); tbody.append(tr);
  }
}

$("markAllPresentBtn")?.addEventListener("click", () => {
  markRosterState.forEach(r => { r.status = "Present"; });
  renderMarkRosterTable();
});

$("markAllAbsentBtn")?.addEventListener("click", () => {
  markRosterState.forEach(r => { r.status = "Absent"; });
  renderMarkRosterTable();
});

$("saveBulkAttendanceBtn")?.addEventListener("click", async () => {
  const subjectId = Number($("markSubjectSelect")?.value);
  const date = $("markDateInput")?.value;
  if (!subjectId || !date || !markRosterState.length) {
    notify("Select a subject, date, and loaded roster first.");
    return;
  }

  const presentCnt = markRosterState.filter(r => r.status === "Present").length;
  const confirmMsg = markSessionExists
    ? `Attendance for ${date} already exists. Overwrite with ${presentCnt}/${markRosterState.length} Present?`
    : `Save attendance for ${date} (${presentCnt} Present, ${markRosterState.length - presentCnt} Absent)?`;
  if (!confirm(confirmMsg)) return;

  const btn = $("saveBulkAttendanceBtn");
  btn.disabled = true;
  btn.textContent = "Saving...";
  try {
    const res = await request("/admin/attendance/bulk", {
      method: "POST",
      body: JSON.stringify({
        subject_id: subjectId,
        date,
        start_time: $("markStartTime")?.value || "",
        end_time: $("markEndTime")?.value || "",
        confirm_update: markSessionExists,
        records: markRosterState.map(r => ({ student_id: r.student_id, status: r.status }))
      })
    });
    notify(res.message);
    await loadMarkRoster();
  } catch (err) {
    if (err.status === 409 && err.data?.requiresConfirmation && confirm(err.message)) {
      try {
        const res2 = await request("/admin/attendance/bulk", {
          method: "POST",
          body: JSON.stringify({
            subject_id: subjectId,
            date,
            start_time: $("markStartTime")?.value || "",
            end_time: $("markEndTime")?.value || "",
            confirm_update: true,
            records: markRosterState.map(r => ({ student_id: r.student_id, status: r.status }))
          })
        });
        notify(res2.message);
        await loadMarkRoster();
      } catch (err2) {
        notify(err2.message);
      }
    } else {
      notify(err.message);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Save Attendance →";
  }
});

// ==================================================
// ADMIN ATTENDANCE HISTORY & RESET / RECTIFY
// ==================================================

$("applyRecordsFilterBtn")?.addEventListener("click", () => { recordsPage = 1; loadAdminRecords(); });

async function loadAdminRecords() {
  const tbody = $("adminRecordsBody");
  try {
    const params = new URLSearchParams({ page: String(recordsPage), limit: "25" });
    if ($("recordsSubjectFilter")?.value) params.set("subject_id", $("recordsSubjectFilter").value);
    if ($("recordsStatusFilter")?.value) params.set("status", $("recordsStatusFilter").value);
    if ($("recordsStartDate")?.value) params.set("start_date", $("recordsStartDate").value);
    if ($("recordsEndDate")?.value) params.set("end_date", $("recordsEndDate").value);
    if ($("recordsSearchInput")?.value.trim()) params.set("search", $("recordsSearchInput").value.trim());

    const data = await request(`/admin/attendance?${params.toString()}`);
    const s = data.summary || { total: 0, present_count: 0, absent_count: 0, attendance_percentage: 0 };
    $("recordsSummaryBar").textContent = `Filtered Records: ${s.total} · Present: ${s.present_count} · Absent: ${s.absent_count} · Rate: ${s.attendance_percentage}%`;

    tbody.replaceChildren();
    if (!data.records.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td"); td.colSpan = 7; td.textContent = "No attendance records match your filters.";
      tr.append(td); tbody.append(tr);
    } else {
      data.records.forEach(r => {
        const tr = document.createElement("tr");
        const tdD = document.createElement("td"); tdD.textContent = r.date;
        const tdT = document.createElement("td"); tdT.textContent = (r.start_time && r.end_time) ? `${r.start_time}–${r.end_time}` : "—";
        const tdS = document.createElement("td"); tdS.textContent = `${r.subject_code} — ${r.subject_name}`;
        const tdI = document.createElement("td"); tdI.textContent = `#${r.student_id}`;
        const tdN = document.createElement("td"); tdN.textContent = r.student_name;
        const tdSt = document.createElement("td"); tdSt.append(makeStatusPill(r.status, r.status === "Present" ? "present" : "absent"));
        const tdU = document.createElement("td"); tdU.textContent = (r.updated_at || r.created_at || "").slice(0, 16);
        tr.append(tdD, tdT, tdS, tdI, tdN, tdSt, tdU);
        tbody.append(tr);
      });
    }

    renderPaginationBar($("recordsPagination"), data.pagination, p => {
      recordsPage = p;
      loadAdminRecords();
    }, "records");
  } catch (err) {
    tbody.replaceChildren();
    const tr = document.createElement("tr");
    const td = document.createElement("td"); td.colSpan = 7; td.textContent = err.message;
    tr.append(td); tbody.append(tr);
  }
}

$("exportHistoryCsvBtn")?.addEventListener("click", () => downloadAttendanceCsv({
  subject_id: $("recordsSubjectFilter")?.value,
  start_date: $("recordsStartDate")?.value,
  end_date: $("recordsEndDate")?.value
}));

function initResetAndRectifyView() {
  updateResetScopeFields();
  loadRectifySession();
}

$("loadRectifyBtn")?.addEventListener("click", loadRectifySession);

async function loadRectifySession() {
  const subjectId = $("rectifySubjectSelect")?.value;
  const date = $("rectifyDateInput")?.value || todayIsoDate();
  $("rectifyDateInput").value = date;
  if (!subjectId) return;

  const tbody = $("rectifyBody");
  try {
    const data = await request(`/admin/attendance?mode=roster&subject_id=${subjectId}&date=${date}`);
    rectifySessionExists = Boolean(data.session_exists);
    rectifyRosterState = data.roster || [];
    $("rectifyStatusBanner").textContent = rectifySessionExists
      ? `Loaded saved session for ${data.subject.code} on ${date} (${data.existing_count} saved records).`
      : `No saved attendance found for ${data.subject.code} on ${date}. Mark attendance first or save new records below.`;
    $("saveRectifyBtn").disabled = !rectifyRosterState.length;
    renderRectifyTable();
  } catch (err) {
    tbody.replaceChildren();
    const tr = document.createElement("tr");
    const td = document.createElement("td"); td.colSpan = 4; td.textContent = err.message;
    tr.append(td); tbody.append(tr);
  }
}

function renderRectifyTable() {
  const tbody = $("rectifyBody");
  tbody.replaceChildren();
  if (!rectifyRosterState.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td"); td.colSpan = 4; td.textContent = "No students in roster.";
    tr.append(td); tbody.append(tr);
    return;
  }
  rectifyRosterState.forEach((r, idx) => {
    const status = r.status === "Absent" ? "Absent" : "Present";
    rectifyRosterState[idx].status = status;
    const tr = document.createElement("tr");
    const c1 = document.createElement("td"); c1.textContent = `#${r.student_id}`;
    const c2 = document.createElement("td"); c2.textContent = r.student_name;
    const c3 = document.createElement("td"); c3.append(makeStatusPill(status, status === "Present" ? "present" : "absent"));
    const c4 = document.createElement("td");
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "mini-btn";
    toggle.textContent = status === "Present" ? "Switch to Absent" : "Switch to Present";
    toggle.onclick = () => {
      rectifyRosterState[idx].status = status === "Present" ? "Absent" : "Present";
      renderRectifyTable();
    };
    c4.append(toggle);
    tr.append(c1, c2, c3, c4);
    tbody.append(tr);
  });
}

$("saveRectifyBtn")?.addEventListener("click", async () => {
  const subjectId = Number($("rectifySubjectSelect")?.value);
  const date = $("rectifyDateInput")?.value;
  if (!subjectId || !date || !rectifyRosterState.length) return;
  if (!confirm(`Confirm rectification of attendance for subject #${subjectId} on ${date}? This will be recorded in Audit Logs.`)) return;

  try {
    const res = await request("/admin/attendance/bulk", {
      method: "POST",
      body: JSON.stringify({
        subject_id: subjectId,
        date,
        confirm_update: true,
        records: rectifyRosterState.map(r => ({ student_id: r.student_id, status: r.status }))
      })
    });
    notify(res.message);
    await loadRectifySession();
  } catch (err) {
    notify(err.message);
  }
});

function updateResetScopeFields() {
  const scope = $("resetScopeSelect")?.value || "subject_date";
  const needsSubject = scope === "subject_date" || scope === "subject_range";
  const needsSingleDate = scope === "subject_date" || scope === "all_subjects_date";
  $("resetSubjectWrap").classList.toggle("hidden", !needsSubject);
  $("resetSingleDateWrap").classList.toggle("hidden", !needsSingleDate);
  $("resetRangeWrap").classList.toggle("hidden", needsSingleDate);
  $("confirmResetBtn").disabled = true;
  $("resetPreviewBox").classList.add("hidden");
  resetPreviewValid = false;
}

["resetScopeSelect", "resetSubjectSelect", "resetDateInput", "resetStartDate", "resetEndDate"].forEach(id => {
  $(id)?.addEventListener("change", () => {
    if (id === "resetScopeSelect") updateResetScopeFields();
    else {
      $("confirmResetBtn").disabled = true;
      resetPreviewValid = false;
    }
  });
});

function buildResetParams() {
  return {
    scope: $("resetScopeSelect").value,
    subject_id: $("resetSubjectSelect").value,
    date: $("resetDateInput").value,
    start_date: $("resetStartDate").value,
    end_date: $("resetEndDate").value
  };
}

$("previewResetBtn")?.addEventListener("click", async () => {
  try {
    const p = buildResetParams();
    const qs = new URLSearchParams(p);
    const data = await request(`/admin/attendance/reset/preview?${qs.toString()}`);
    const box = $("resetPreviewBox");
    box.replaceChildren();
    const strong = document.createElement("strong");
    strong.textContent = `Impact Preview: ${data.affected_count} attendance record(s) will be permanently deleted`;
    const desc = document.createElement("p");
    desc.textContent = `Scope: ${data.description}. Student accounts, subject definitions, and enrollments will remain completely intact.`;
    box.append(strong, desc);
    box.classList.remove("hidden");
    resetPreviewValid = data.affected_count > 0;
    $("confirmResetBtn").disabled = !resetPreviewValid;
    if (data.affected_count === 0) notify("No matching attendance records found for this scope.");
  } catch (err) {
    notify(err.message);
  }
});

$("confirmResetBtn")?.addEventListener("click", async () => {
  if (!resetPreviewValid) return;
  const p = buildResetParams();
  if (!confirm("WARNING: You are about to permanently delete matching attendance records. Continue?")) return;

  try {
    const res = await request("/admin/attendance/reset", {
      method: "POST",
      body: JSON.stringify({ ...p, confirm_reset: true })
    });
    notify(res.message);
    $("resetPreviewBox").classList.add("hidden");
    $("confirmResetBtn").disabled = true;
    resetPreviewValid = false;
  } catch (err) {
    notify(err.message);
  }
});

// ==================================================
// ADMIN REPORTS & CSV EXPORT
// ==================================================

$("applyReportsFilterBtn")?.addEventListener("click", loadAdminReports);

async function downloadAttendanceCsv({ subject_id, start_date, end_date }) {
  try {
    const params = new URLSearchParams();
    if (subject_id) params.set("subject_id", subject_id);
    if (start_date) params.set("start_date", start_date);
    if (end_date) params.set("end_date", end_date);

    const response = await fetch(`${API}/admin/attendance/export?${params.toString()}`, {
      headers: { Authorization: `Bearer ${authToken}` }
    });
    if (!response.ok) throw new Error("Failed to export CSV report");
    const csvText = await response.text();
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `campusconnect-attendance-${todayIsoDate()}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notify("CSV report exported.");
  } catch (err) {
    notify(err.message);
  }
}

$("exportCsvBtn")?.addEventListener("click", () => downloadAttendanceCsv({
  subject_id: $("reportsSubjectFilter")?.value,
  start_date: $("reportsStartDate")?.value,
  end_date: $("reportsEndDate")?.value
}));

async function loadAdminReports() {
  try {
    const params = new URLSearchParams();
    if ($("reportsSubjectFilter")?.value) params.set("subject_id", $("reportsSubjectFilter").value);
    if ($("reportsStartDate")?.value) params.set("start_date", $("reportsStartDate").value);
    if ($("reportsEndDate")?.value) params.set("end_date", $("reportsEndDate").value);

    const data = await request(`/admin/attendance/summary?${params.toString()}`);

    const subjBody = $("reportsSubjectBody");
    subjBody.replaceChildren();
    data.subjects.forEach(s => {
      const tr = document.createElement("tr");
      const c1 = document.createElement("td"); c1.textContent = `${s.code} — ${s.name}`;
      const c2 = document.createElement("td"); c2.textContent = String(s.sessions_count);
      const c3 = document.createElement("td"); c3.textContent = String(s.present_count);
      const c4 = document.createElement("td"); c4.textContent = String(s.absent_count);
      const c5 = document.createElement("td"); c5.append(makeStatusPill(`${s.attendance_percentage}%`, s.attendance_percentage >= 75 || !s.total_records ? "present" : "absent"));
      tr.append(c1, c2, c3, c4, c5);
      subjBody.append(tr);
    });

    const lowBody = $("reportsLowAttendanceBody");
    lowBody.replaceChildren();
    if (!data.low_attendance_students.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td"); td.colSpan = 5; td.textContent = "No students below 75% in this filter range.";
      tr.append(td); lowBody.append(tr);
    } else {
      data.low_attendance_students.forEach(st => {
        const tr = document.createElement("tr");
        const c1 = document.createElement("td"); c1.textContent = `#${st.id}`;
        const c2 = document.createElement("td"); c2.textContent = st.name;
        const c3 = document.createElement("td"); c3.textContent = String(st.total_classes);
        const c4 = document.createElement("td"); c4.textContent = String(st.present_count);
        const c5 = document.createElement("td"); c5.append(makeStatusPill(`${st.attendance_percentage}%`, "absent"));
        tr.append(c1, c2, c3, c4, c5);
        lowBody.append(tr);
      });
    }

    const stuBody = $("reportsStudentBody");
    stuBody.replaceChildren();
    data.students.forEach(st => {
      const tr = document.createElement("tr");
      const c1 = document.createElement("td"); c1.textContent = `#${st.id}`;
      const c2 = document.createElement("td"); c2.textContent = st.name;
      const c3 = document.createElement("td"); c3.textContent = st.email;
      const c4 = document.createElement("td"); c4.textContent = String(st.total_classes);
      const c5 = document.createElement("td"); c5.textContent = String(st.present_count);
      const c6 = document.createElement("td"); c6.textContent = String(st.absent_count);
      const c7 = document.createElement("td");
      c7.append(st.total_classes ? makeStatusPill(`${st.attendance_percentage}%`, st.below_75 ? "absent" : "present") : makeStatusPill("No classes", "neutral"));
      tr.append(c1, c2, c3, c4, c5, c6, c7);
      stuBody.append(tr);
    });
  } catch (err) {
    notify(err.message);
  }
}

// ==================================================
// ADMIN NOTICES & EVENTS (TARGETED & PUBLISH CONTROL)
// ==================================================

$("noticeAudienceType")?.addEventListener("change", () => {
  $("noticeSubjectsWrap").classList.toggle("hidden", $("noticeAudienceType").value !== "subjects");
});

$("eventAudienceType")?.addEventListener("change", () => {
  $("eventSubjectsWrap").classList.toggle("hidden", $("eventAudienceType").value !== "subjects");
});

$("cancelNoticeEditBtn")?.addEventListener("click", resetNoticeForm);
$("cancelEventEditBtn")?.addEventListener("click", resetEventForm);

function resetNoticeForm() {
  $("noticeForm").reset();
  $("editNoticeId").value = "";
  $("noticeFormHeading").textContent = "Publish Notice";
  $("noticeSubmitBtn").textContent = "Save Notice →";
  $("noticePubDate").value = todayIsoDate();
  $("noticeCategory").value = "General";
  $("noticePublished").checked = true;
  $("noticeAudienceType").value = "all";
  $("noticeSubjectsWrap").classList.add("hidden");
  renderSubjectCheckboxes($("noticeSubjectsCheckboxes"), null, false);
  $("cancelNoticeEditBtn").classList.add("hidden");
}

function resetEventForm() {
  $("eventForm").reset();
  $("editEventId").value = "";
  $("eventFormHeading").textContent = "Create Event";
  $("eventSubmitBtn").textContent = "Save Event →";
  $("eventPublished").checked = true;
  $("eventAudienceType").value = "all";
  $("eventSubjectsWrap").classList.add("hidden");
  renderSubjectCheckboxes($("eventSubjectsCheckboxes"), null, false);
  $("cancelEventEditBtn").classList.add("hidden");
}

["adminNoticeSearch", "adminNoticeSubjectFilter", "adminNoticePriorityFilter"].forEach(id => {
  $(id)?.addEventListener(id === "adminNoticeSearch" ? "input" : "change", loadAdminNotices);
});

["adminEventSearch", "adminEventCategoryFilter", "adminEventStatusFilter"].forEach(id => {
  $(id)?.addEventListener(id === "adminEventSearch" ? "input" : "change", loadAdminEvents);
});

async function loadAdminNotices() {
  const container = $("adminNoticeList");
  try {
    const params = new URLSearchParams();
    if ($("adminNoticeSearch")?.value.trim()) params.set("search", $("adminNoticeSearch").value.trim());
    if ($("adminNoticeSubjectFilter")?.value) params.set("subject_id", $("adminNoticeSubjectFilter").value);
    if ($("adminNoticePriorityFilter")?.value) params.set("priority", $("adminNoticePriorityFilter").value);
    const data = await request(`/notices?${params.toString()}`);
    renderNoticesList(container, data.notices || [], true);
  } catch (err) {
    container.textContent = err.message || "Unable to load notices.";
  }
}

async function loadAdminEvents() {
  const container = $("adminEventList");
  try {
    const params = new URLSearchParams();
    if ($("adminEventSearch")?.value.trim()) params.set("search", $("adminEventSearch").value.trim());
    if ($("adminEventCategoryFilter")?.value) params.set("category", $("adminEventCategoryFilter").value);
    if ($("adminEventStatusFilter")?.value) params.set("status", $("adminEventStatusFilter").value);
    const data = await request(`/events?${params.toString()}`);
    renderEventsList(container, data.events || [], true);
  } catch (err) {
    container.textContent = err.message || "Unable to load events.";
  }
}

$("noticeForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const editId = $("editNoticeId").value;
  const audienceType = $("noticeAudienceType").value;
  const subjectIds = audienceType === "subjects" ? getCheckedSubjectIds($("noticeSubjectsCheckboxes")) : [];
  if (audienceType === "subjects" && !subjectIds.length) {
    notify("Select at least one target subject.");
    return;
  }

  const button = $("noticeSubmitBtn");
  button.disabled = true;
  button.textContent = "Saving...";
  try {
    await request(editId ? `/notices/${editId}` : "/notices", {
      method: editId ? "PUT" : "POST",
      body: JSON.stringify({
        title: $("noticeTitle").value.trim(),
        content: $("noticeContent").value.trim(),
        priority: $("noticePriority").value,
        category: $("noticeCategory").value.trim() || "General",
        publication_date: $("noticePubDate").value || todayIsoDate(),
        expiry_date: $("noticeExpiryDate").value || null,
        audience_type: audienceType,
        subject_ids: subjectIds,
        is_published: $("noticePublished").checked
      })
    });
    resetNoticeForm();
    await loadAdminNotices();
    notify(editId ? "Notice updated." : "Notice created.");
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Save Notice →";
  }
});

$("eventForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const editId = $("editEventId").value;
  const audienceType = $("eventAudienceType").value;
  const subjectIds = audienceType === "subjects" ? getCheckedSubjectIds($("eventSubjectsCheckboxes")) : [];
  if (audienceType === "subjects" && !subjectIds.length) {
    notify("Select at least one target subject.");
    return;
  }

  const button = $("eventSubmitBtn");
  button.disabled = true;
  button.textContent = "Saving...";
  try {
    await request(editId ? `/events/${editId}` : "/events", {
      method: editId ? "PUT" : "POST",
      body: JSON.stringify({
        title: $("eventTitle").value.trim(),
        description: $("eventDescription").value.trim(),
        event_date: $("eventDate").value,
        start_time: $("eventStartTime").value || "",
        end_time: $("eventEndTime").value || "",
        venue: $("eventVenue").value.trim(),
        category: $("eventCategory").value,
        audience_type: audienceType,
        subject_ids: subjectIds,
        is_published: $("eventPublished").checked
      })
    });
    resetEventForm();
    await loadAdminEvents();
    notify(editId ? "Event updated." : "Event created.");
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Save Event →";
  }
});

function populateNoticeFormForEdit(notice) {
  $("editNoticeId").value = String(notice.id);
  $("noticeFormHeading").textContent = `Edit Notice #${notice.id}`;
  $("noticeSubmitBtn").textContent = "Update Notice →";
  $("noticeTitle").value = notice.title;
  $("noticeContent").value = notice.content;
  $("noticePriority").value = notice.priority || "normal";
  $("noticeCategory").value = notice.category || "General";
  $("noticePubDate").value = notice.publication_date || todayIsoDate();
  $("noticeExpiryDate").value = notice.expiry_date || "";
  $("noticeAudienceType").value = notice.audience_type === "subjects" ? "subjects" : "all";
  $("noticeSubjectsWrap").classList.toggle("hidden", $("noticeAudienceType").value !== "subjects");
  renderSubjectCheckboxes($("noticeSubjectsCheckboxes"), (notice.subjects || []).map(s => s.id), false);
  $("noticePublished").checked = Boolean(notice.is_published);
  $("cancelNoticeEditBtn").classList.remove("hidden");
  $("noticeForm").scrollIntoView({ behavior: "smooth" });
}

function populateEventFormForEdit(ev) {
  $("editEventId").value = String(ev.id);
  $("eventFormHeading").textContent = `Edit Event #${ev.id}`;
  $("eventSubmitBtn").textContent = "Update Event →";
  $("eventTitle").value = ev.title;
  $("eventDescription").value = ev.description;
  $("eventDate").value = ev.event_date;
  $("eventStartTime").value = ev.start_time || "";
  $("eventEndTime").value = ev.end_time || "";
  $("eventVenue").value = ev.venue || "";
  $("eventCategory").value = ev.category || "General";
  $("eventAudienceType").value = ev.audience_type === "subjects" ? "subjects" : "all";
  $("eventSubjectsWrap").classList.toggle("hidden", $("eventAudienceType").value !== "subjects");
  renderSubjectCheckboxes($("eventSubjectsCheckboxes"), (ev.subjects || []).map(s => s.id), false);
  $("eventPublished").checked = Boolean(ev.is_published);
  $("cancelEventEditBtn").classList.remove("hidden");
  $("eventForm").scrollIntoView({ behavior: "smooth" });
}

async function toggleNoticePublish(notice) {
  try {
    await request(`/notices/${notice.id}/publish`, {
      method: "PATCH",
      body: JSON.stringify({ is_published: !notice.is_published })
    });
    await loadAdminNotices();
    notify(notice.is_published ? "Notice unpublished." : "Notice published.");
  } catch (err) {
    notify(err.message);
  }
}

async function toggleEventPublish(ev) {
  try {
    await request(`/events/${ev.id}/publish`, {
      method: "PATCH",
      body: JSON.stringify({ is_published: !ev.is_published })
    });
    await loadAdminEvents();
    notify(ev.is_published ? "Event unpublished." : "Event published.");
  } catch (err) {
    notify(err.message);
  }
}

async function deleteNotice(id) {
  if (!confirm("Are you sure you want to delete this notice?")) return;
  try {
    await request(`/notices/${id}`, { method: "DELETE" });
    await loadAdminNotices();
    notify("Notice deleted.");
  } catch (error) {
    notify(error.message);
  }
}

async function deleteEvent(id) {
  if (!confirm("Are you sure you want to delete this event?")) return;
  try {
    await request(`/events/${id}`, { method: "DELETE" });
    await loadAdminEvents();
    notify("Event deleted.");
  } catch (error) {
    notify(error.message);
  }
}

function renderNoticesList(container, notices, isAdmin) {
  container.replaceChildren();
  if (!notices.length) {
    container.textContent = "No notices match the selected criteria.";
    return;
  }
  notices.forEach(notice => {
    const item = document.createElement("div");
    item.className = "record";
    const title = document.createElement("strong"); title.textContent = notice.title;

    const badges = document.createElement("div");
    badges.className = "badge-row";
    const prio = notice.priority || "normal";
    badges.append(makeTagChip(prio.toUpperCase(), `priority-${prio}`));
    if (notice.category) badges.append(makeTagChip(notice.category));
    if (notice.audience_type === "subjects" && (notice.subjects || []).length) {
      badges.append(makeTagChip(notice.subjects.map(s => s.code).join(", ")));
    } else {
      badges.append(makeTagChip("All Students"));
    }
    if (isAdmin && !notice.is_published) badges.append(makeTagChip("Draft", "draft"));

    const content = document.createElement("p"); content.textContent = notice.content;
    const meta = document.createElement("small");
    meta.textContent = `Published: ${notice.publication_date || (notice.created_at || "").slice(0, 10)}${notice.expiry_date ? ` · Expires: ${notice.expiry_date}` : ""}`;

    item.append(title, badges, content, meta);
    if (isAdmin) {
      const actions = document.createElement("div");
      actions.className = "action-links";
      actions.style.marginTop = "8px";

      const editBtn = document.createElement("button"); editBtn.type = "button"; editBtn.className = "mini-btn";
      editBtn.textContent = "Edit"; editBtn.onclick = () => populateNoticeFormForEdit(notice);

      const pubBtn = document.createElement("button"); pubBtn.type = "button"; pubBtn.className = "mini-btn";
      pubBtn.textContent = notice.is_published ? "Unpublish" : "Publish";
      pubBtn.onclick = () => toggleNoticePublish(notice);

      const delBtn = document.createElement("button"); delBtn.type = "button"; delBtn.className = "mini-btn danger";
      delBtn.textContent = "Delete"; delBtn.onclick = () => deleteNotice(notice.id);

      actions.append(editBtn, pubBtn, delBtn);
      item.append(actions);
    }
    container.append(item);
  });
}

function renderEventsList(container, events, isAdmin) {
  container.replaceChildren();
  if (!events.length) {
    container.textContent = "No events found.";
    return;
  }

  const upcoming = events.filter(e => !e.is_completed);
  const completed = events.filter(e => e.is_completed);

  const appendGroup = (headingText, list) => {
    if (!list.length) return;
    if (upcoming.length && completed.length) {
      const h = document.createElement("div");
      h.className = "group-heading";
      h.textContent = headingText;
      container.append(h);
    }
    list.forEach(ev => {
      const item = document.createElement("div");
      item.className = "record";
      const title = document.createElement("strong"); title.textContent = ev.title;

      const badges = document.createElement("div");
      badges.className = "badge-row";
      badges.append(makeTagChip(ev.is_completed ? "Completed" : "Upcoming", ev.is_completed ? "completed" : "upcoming"));
      badges.append(makeTagChip(ev.category || "General"));
      if (ev.audience_type === "subjects" && (ev.subjects || []).length) {
        badges.append(makeTagChip(ev.subjects.map(s => s.code).join(", ")));
      } else {
        badges.append(makeTagChip("All Students"));
      }
      if (isAdmin && !ev.is_published) badges.append(makeTagChip("Draft", "draft"));

      const desc = document.createElement("p"); desc.textContent = ev.description;
      const timeStr = ev.start_time ? ` · ${ev.start_time}${ev.end_time ? `-${ev.end_time}` : ""}` : "";
      const venueStr = ev.venue ? ` · Venue: ${ev.venue}` : "";
      const meta = document.createElement("small");
      meta.textContent = `Date: ${ev.event_date}${timeStr}${venueStr}`;

      item.append(title, badges, desc, meta);
      if (isAdmin) {
        const actions = document.createElement("div");
        actions.className = "action-links";
        actions.style.marginTop = "8px";

        const editBtn = document.createElement("button"); editBtn.type = "button"; editBtn.className = "mini-btn";
        editBtn.textContent = "Edit"; editBtn.onclick = () => populateEventFormForEdit(ev);

        const pubBtn = document.createElement("button"); pubBtn.type = "button"; pubBtn.className = "mini-btn";
        pubBtn.textContent = ev.is_published ? "Unpublish" : "Publish";
        pubBtn.onclick = () => toggleEventPublish(ev);

        const delBtn = document.createElement("button"); delBtn.type = "button"; delBtn.className = "mini-btn danger";
        delBtn.textContent = "Delete"; delBtn.onclick = () => deleteEvent(ev.id);

        actions.append(editBtn, pubBtn, delBtn);
        item.append(actions);
      }
      container.append(item);
    });
  };

  appendGroup("Upcoming Events", upcoming);
  appendGroup("Completed Events", completed);
}

// ==================================================
// ADMIN AUDIT LOGS & PROFILE
// ==================================================

$("auditActionFilter")?.addEventListener("change", () => { auditPage = 1; loadAdminAuditLogs(); });

async function loadAdminAuditLogs() {
  const tbody = $("auditLogsBody");
  try {
    const params = new URLSearchParams({
      page: String(auditPage),
      limit: "20",
      action: $("auditActionFilter")?.value || ""
    });
    const data = await request(`/admin/audit-logs?${params.toString()}`);
    tbody.replaceChildren();
    if (!data.logs.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td"); td.colSpan = 5; td.textContent = "No audit logs recorded for this filter.";
      tr.append(td); tbody.append(tr);
    } else {
      data.logs.forEach(log => {
        const tr = document.createElement("tr");
        const c1 = document.createElement("td"); c1.textContent = (log.created_at || "").slice(0, 19);
        const c2 = document.createElement("td"); c2.textContent = log.actor_name || `#${log.actor_id}`;
        const c3 = document.createElement("td"); c3.append(makeTagChip(log.action));
        const c4 = document.createElement("td"); c4.textContent = `${log.entity_type} ${log.entity_id || ""}`;
        const c5 = document.createElement("td"); c5.textContent = log.details || "";
        tr.append(c1, c2, c3, c4, c5);
        tbody.append(tr);
      });
    }
    renderPaginationBar($("auditPagination"), data.pagination, p => {
      auditPage = p;
      loadAdminAuditLogs();
    }, "logs");
  } catch (err) {
    tbody.replaceChildren();
    const tr = document.createElement("tr");
    const td = document.createElement("td"); td.colSpan = 5; td.textContent = err.message;
    tr.append(td); tbody.append(tr);
  }
}

function loadAdminProfile() {
  const grid = $("adminProfileDetails");
  grid.replaceChildren();
  const fields = [
    ["Administrator Name", currentUser.name],
    ["Email Address", currentUser.email],
    ["Role", "Administrator"],
    ["Account ID", `#${currentUser.id}`]
  ];
  fields.forEach(([label, value]) => {
    const card = document.createElement("div"); card.className = "profile-field";
    const sm = document.createElement("small"); sm.textContent = label;
    const st = document.createElement("strong"); st.textContent = value;
    card.append(sm, st);
    grid.append(card);
  });

  const box = $("adminSettingsInfo");
  box.replaceChildren();
  const rows = [
    ["Active Subjects", `${cachedSubjects.map(s => `${s.code} (${s.enrolled_students})`).join(", ")}`],
    ["Student Password Policy", "Newly created student accounts use the default bcrypt-hashed student password unless a custom password is provided. Custom passwords require at least 8 characters and are never returned in API responses or logs."],
    ["Attendance Reset & Audit Safety", "Resetting attendance removes ONLY matching attendance rows after preview and confirmation; student accounts, subject rosters, and audit logs remain preserved."]
  ];
  rows.forEach(([k, v]) => {
    const item = document.createElement("div"); item.className = "progress-item";
    const strong = document.createElement("strong"); strong.textContent = k;
    const p = document.createElement("p"); p.className = "muted-sub"; p.textContent = v;
    item.append(strong, p);
    box.append(item);
  });
}

// ==================================================
// STUDENT PORTAL LOGIC (STRICTLY SELF-SCOPED)
// ==================================================

async function loadStudentOverview() {
  try {
    const [sumData, noticesData, eventsData] = await Promise.all([
      request("/student/attendance/summary"),
      request("/notices"),
      request("/events?status=upcoming")
    ]);

    const o = sumData.overview;
    $("stuKpiPct").textContent = `${o.attendance_percentage}%`;
    $("stuKpiTotal").textContent = String(o.total_classes);
    $("stuKpiPresent").textContent = String(o.present_count);
    $("stuKpiAbsent").textContent = String(o.absent_count);
    $("stuKpiStatus").textContent = o.total_classes === 0
      ? "No classes recorded yet"
      : (o.below_75 ? "Below 75% requirement" : "Good standing (75%+)");

    const alertEl = $("studentLowAttendanceAlert");
    if (o.below_75) {
      alertEl.textContent = `Attendance Warning: Your overall attendance is ${o.attendance_percentage}%, which is below the 75% minimum requirement.`;
      alertEl.classList.remove("hidden");
    } else {
      alertEl.classList.add("hidden");
    }

    const subjBox = $("studentOverviewSubjects");
    subjBox.replaceChildren();
    if (!sumData.subjects.length) {
      subjBox.textContent = "You are not enrolled in any subjects yet.";
    } else {
      sumData.subjects.forEach(s => {
        const item = document.createElement("div"); item.className = "progress-item";
        const top = document.createElement("div"); top.className = "progress-item-top";
        const left = document.createElement("span"); left.textContent = `${SUBJECT_ICONS[s.code] || "◫"} ${s.code} — ${s.name}`;
        const right = document.createElement("span");
        right.textContent = s.total_classes ? `${s.attendance_percentage}% (${s.present_count}/${s.total_classes})` : "No classes yet";
        top.append(left, right);
        item.append(top, makeProgressBar(s.attendance_percentage));
        subjBox.append(item);
      });
    }

    renderNoticesList($("studentOverviewNotices"), (noticesData.notices || []).slice(0, 4), false);
    renderEventsList($("studentOverviewEvents"), (eventsData.events || []).slice(0, 3), false);
  } catch (err) {
    $("studentOverviewSubjects").textContent = err.message || "Unable to load student overview.";
  }
}

async function loadStudentSubjects() {
  const grid = $("studentSubjectsGrid");
  try {
    const data = await request("/student/attendance/summary");
    grid.replaceChildren();
    if (!data.subjects.length) {
      grid.textContent = "No enrolled subjects found.";
      return;
    }
    data.subjects.forEach(s => {
      const card = document.createElement("article"); card.className = "subject-card";
      const head = document.createElement("div"); head.className = "subject-card-head";
      const code = document.createElement("span"); code.className = "subject-code";
      code.textContent = `${SUBJECT_ICONS[s.code] || "◫"} ${s.code}`;
      const badge = s.total_classes === 0
        ? makeStatusPill("No classes", "neutral")
        : makeStatusPill(`${s.attendance_percentage}%`, s.below_75 ? "absent" : "present");
      head.append(code, badge);

      const title = document.createElement("h4"); title.textContent = s.name;
      const row = document.createElement("div"); row.className = "subject-stats-row";
      const tot = document.createElement("span"); tot.textContent = `Classes: ${s.total_classes}`;
      const pre = document.createElement("span"); pre.textContent = `Present: ${s.present_count}`;
      const abs = document.createElement("span"); abs.textContent = `Absent: ${s.absent_count}`;
      row.append(tot, pre, abs);

      card.append(head, title, makeProgressBar(s.attendance_percentage), row);
      grid.append(card);
    });
  } catch (err) {
    grid.textContent = err.message || "Unable to load subjects.";
  }
}

$("applyStuHistoryBtn")?.addEventListener("click", loadStudentHistory);

async function loadStudentHistory() {
  const tbody = $("studentHistoryBody");
  try {
    const params = new URLSearchParams();
    if ($("stuHistorySubjectFilter")?.value) params.set("subject_id", $("stuHistorySubjectFilter").value);
    if ($("stuHistoryStartDate")?.value) params.set("start_date", $("stuHistoryStartDate").value);
    if ($("stuHistoryEndDate")?.value) params.set("end_date", $("stuHistoryEndDate").value);

    const data = await request(`/student/attendance?${params.toString()}`);
    tbody.replaceChildren();
    if (!data.attendance.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td"); td.colSpan = 4; td.textContent = "No attendance records found.";
      tr.append(td); tbody.append(tr);
      return;
    }

    data.attendance.forEach(r => {
      const tr = document.createElement("tr");
      const tdD = document.createElement("td"); tdD.textContent = r.date;
      const tdT = document.createElement("td"); tdT.textContent = (r.start_time && r.end_time) ? `${r.start_time}–${r.end_time}` : "—";
      const tdS = document.createElement("td"); tdS.textContent = `${r.subject_code} — ${r.subject_name}`;
      const tdSt = document.createElement("td"); tdSt.append(makeStatusPill(r.status, r.status === "Present" ? "present" : "absent"));
      tr.append(tdD, tdT, tdS, tdSt);
      tbody.append(tr);
    });
  } catch (err) {
    tbody.replaceChildren();
    const tr = document.createElement("tr");
    const td = document.createElement("td"); td.colSpan = 4; td.textContent = err.message;
    tr.append(td); tbody.append(tr);
  }
}

["stuNoticeSearch", "stuNoticeSubjectFilter", "stuNoticePriorityFilter"].forEach(id => {
  $(id)?.addEventListener(id === "stuNoticeSearch" ? "input" : "change", loadStudentNotices);
});

async function loadStudentNotices() {
  try {
    const params = new URLSearchParams();
    if ($("stuNoticeSearch")?.value.trim()) params.set("search", $("stuNoticeSearch").value.trim());
    if ($("stuNoticeSubjectFilter")?.value) params.set("subject_id", $("stuNoticeSubjectFilter").value);
    if ($("stuNoticePriorityFilter")?.value) params.set("priority", $("stuNoticePriorityFilter").value);
    const data = await request(`/notices?${params.toString()}`);
    renderNoticesList($("studentNoticeList"), data.notices || [], false);
  } catch (err) {
    $("studentNoticeList").textContent = err.message || "Unable to load notices.";
  }
}

["stuEventSearch", "stuEventCategoryFilter", "stuEventStatusFilter"].forEach(id => {
  $(id)?.addEventListener(id === "stuEventSearch" ? "input" : "change", loadStudentEvents);
});

async function loadStudentEvents() {
  try {
    const params = new URLSearchParams();
    if ($("stuEventSearch")?.value.trim()) params.set("search", $("stuEventSearch").value.trim());
    if ($("stuEventCategoryFilter")?.value) params.set("category", $("stuEventCategoryFilter").value);
    if ($("stuEventStatusFilter")?.value) params.set("status", $("stuEventStatusFilter").value);
    const data = await request(`/events?${params.toString()}`);
    renderEventsList($("studentEventList"), data.events || [], false);
  } catch (err) {
    $("studentEventList").textContent = err.message || "Unable to load events.";
  }
}

async function loadStudentProfile() {
  const grid = $("studentProfileDetails");
  grid.replaceChildren();
  const fields = [
    ["Student Name", currentUser.name],
    ["Student ID", `#${currentUser.id}`],
    ["Email Address", currentUser.email],
    ["Account Status", currentUser.email_verified ? "Verified (Active)" : "Pending Verification"]
  ];
  fields.forEach(([label, value]) => {
    const card = document.createElement("div"); card.className = "profile-field";
    const sm = document.createElement("small"); sm.textContent = label;
    const st = document.createElement("strong"); st.textContent = value;
    card.append(sm, st);
    grid.append(card);
  });

  const subBox = $("studentProfileSubjects");
  subBox.replaceChildren();
  let enrolled = currentUser.enrolled_subjects || [];
  if (!enrolled.length) {
    try {
      const me = await request("/me");
      if (me.user?.enrolled_subjects) {
        currentUser = me.user;
        enrolled = me.user.enrolled_subjects;
      }
    } catch {}
  }
  if (!enrolled.length) {
    subBox.textContent = "Not enrolled in any subjects yet.";
  } else {
    enrolled.forEach(s => subBox.append(makeTagChip(`${s.code} — ${s.name}`)));
  }
}

// ==================================================
// SESSION MANAGEMENT & CLEANUP
// ==================================================

function clearSessionState(statusMessage = "") {
  authToken = null;
  currentUser = null;
  cachedSubjects = [];
  markRosterState = [];
  rectifyRosterState = [];
  removeStoredValue(TOKEN_KEY);
  removeStoredValue(USER_KEY);

  $("dashboard").classList.add("hidden");
  $("adminNav").classList.add("hidden");
  $("studentNav").classList.add("hidden");
  $("adminViews").classList.add("hidden");
  $("studentViews").classList.add("hidden");
  $("login").classList.remove("hidden");
  $("loginForm").reset();
  $("registerForm").reset();
  $("email").value = "";
  $("password").value = "";
  resendVerificationButton.hidden = true;
  setAuthMode("login");
  if (statusMessage) {
    message(statusMessage);
  }
  updateNavigation();
}

$("logoutButton").addEventListener("click", () => {
  clearSessionState();
  $("home").scrollIntoView({ behavior: "smooth" });
  notify("You have signed out.");
});

async function restoreSession() {
  if (!authToken) {
    removeStoredValue(USER_KEY);
    $("dashboard").classList.add("hidden");
    $("login").classList.remove("hidden");
    updateNavigation();
    return;
  }
  try {
    const data = await request("/me");
    if (data.user) {
      currentUser = data.user;
      setStoredValue(USER_KEY, JSON.stringify(currentUser));
      showDashboard(false);
    } else {
      clearSessionState();
    }
  } catch {
    clearSessionState();
  }
}

if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add("visible");
        observer.unobserve(entry.target);
      }
    });
  }, { threshold: 0.12 });

  document.querySelectorAll(".reveal").forEach(element => observer.observe(element));
} else {
  document.querySelectorAll(".reveal").forEach(element => element.classList.add("visible"));
}

restoreSession();
