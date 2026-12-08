const API = "/api";
let currentUser = null;
let authToken = null;

const $ = id => document.getElementById(id);

async function request(endpoint, options = {}) {
  const response = await fetch(API + endpoint, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {})
    }
  });

  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { throw new Error("The server returned an invalid response."); }

  if (!response.ok) throw new Error(data.message || `Request failed (${response.status})`);
  return data;
}

function notify(text) {
  const toast = $("toast");
  toast.textContent = text;
  toast.classList.add("show");
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => toast.classList.remove("show"), 3000);
}

function message(text, type = "error") {
  $("authMessage").textContent = text;
  $("authMessage").className = `message ${text ? type : ""}`;
}

// Allow students to request another verification email after a failed unverified login.
const resendVerificationButton = document.createElement("button");
resendVerificationButton.type = "button";
resendVerificationButton.className = "button secondary-button";
resendVerificationButton.textContent = "Resend verification email";
resendVerificationButton.hidden = true;
$("authMessage").insertAdjacentElement("afterend",resendVerificationButton);

resendVerificationButton.addEventListener("click",async () => {
  try {
    const email = $("email").value.trim();
    if (!email) throw new Error("Enter your email address first.");
    const result = await request("/resend-verification",{
      method:"POST",
      body:JSON.stringify({email})
    });
    message(result.message,"success");
  } catch(error) {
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
$("showRegister")?.addEventListener("click", () => setAuthMode("register"));
$("showLogin")?.addEventListener("click", () => setAuthMode("login"));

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

$("menuToggle").addEventListener("click", () => {
  $("mainNav").classList.toggle("open");
});

document.querySelectorAll("#mainNav a:not(#navLogin)").forEach(link => {
  link.addEventListener("click", () => $("mainNav").classList.remove("open"));
});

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
        email: $("regEmail").value.trim(),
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

function showDashboard() {
  $("login").classList.add("hidden");
  $("dashboard").classList.remove("hidden");
  $("welcomeText").textContent = "Welcome, " + currentUser.name;
  $("adminPanel").classList.toggle("hidden", currentUser.role !== "admin");
  $("attendanceAdmin").classList.toggle("hidden", currentUser.role !== "admin");
  updateNavigation();
  $("dashboard").scrollIntoView({ behavior: "smooth" });
  loadDashboard();
}

async function loadDashboard() {
  const tasks = [loadNotices(), loadEvents(), loadAttendance()];
  if (currentUser.role === "admin") tasks.push(loadStudents());

  const results = await Promise.allSettled(tasks);
  const failed = results.filter(result => result.status === "rejected");
  if (failed.length) notify("Some dashboard information could not be loaded.");
}

async function loadNotices() {
  const data = await request("/notices");
  const container = $("noticeList");
  container.replaceChildren();

  if (!data.notices?.length) {
    container.textContent = "No notices published yet.";
    return;
  }

  data.notices.forEach(notice => {
    const item = document.createElement("div");
    item.className = "record";

    const title = document.createElement("strong");
    title.textContent = notice.title;

    const content = document.createElement("p");
    content.textContent = notice.content;

    item.append(title, content);

    if (currentUser.role === "admin") {
      const button = document.createElement("button");
      button.className = "delete-button";
      button.textContent = "Delete notice";
      button.onclick = () => deleteNotice(notice.id);
      item.append(button);
    }
    container.append(item);
  });
}

async function loadEvents() {
  const data = await request("/events");
  const container = $("eventList");
  container.replaceChildren();

  if (!data.events?.length) {
    container.textContent = "No upcoming events.";
    return;
  }

  data.events.forEach(event => {
    const item = document.createElement("div");
    item.className = "record";

    const title = document.createElement("strong");
    title.textContent = event.title;

    const description = document.createElement("p");
    description.textContent = event.description;

    const date = document.createElement("small");
    date.textContent = "Event date: " + event.event_date;

    item.append(title, description, date);

    if (currentUser.role === "admin") {
      const button = document.createElement("button");
      button.className = "delete-button";
      button.textContent = "Delete event";
      button.onclick = () => deleteEvent(event.id);
      item.append(button);
    }
    container.append(item);
  });
}

async function loadAttendance() {
  const container = $("attendanceList");
  container.replaceChildren();

  if (currentUser.role === "admin") {
    container.textContent = "Use the attendance form to record student attendance.";
    return;
  }

  const data = await request("/attendance");

  if (!data.attendance?.length) {
    container.textContent = "No attendance records yet.";
    return;
  }

  data.attendance.forEach(record => {
    const item = document.createElement("div");
    item.className = "record";
    item.textContent = `${record.subject} | ${record.date} | ${record.status}`;
    container.append(item);
  });
}

async function loadStudents() {
  const data = await request("/students");
  const container = $("studentList");
  container.replaceChildren();

  const attendanceSelect = $("attendanceStudentId");
  const viewSelect = $("attendanceViewStudent");
  attendanceSelect.replaceChildren(new Option("Select a student",""));
  viewSelect.replaceChildren(new Option("Select a student",""));

  if (!data.students?.length) {
    container.textContent = "No students registered.";
    return;
  }

  data.students.forEach(student => {
    attendanceSelect.add(new Option(`${student.name} (ID: ${student.id})`,student.id));
    viewSelect.add(new Option(`${student.name} (ID: ${student.id})`,student.id));
    const item = document.createElement("div");
    item.className = "record";

    const name = document.createElement("strong");
    name.textContent = student.name;

    const email = document.createElement("small");
    email.textContent = `${student.email} | ID: ${student.id} | ${student.email_verified ? "Verified" : "Unverified"}`;

    const button = document.createElement("button");
    button.className = "delete-button";
    button.textContent = "Delete student";
    button.onclick = () => deleteStudent(student.id);

    item.append(name, email, button);
    container.append(item);
  });
}

$("createStudentForm").addEventListener("submit",async event => {
  event.preventDefault();
  const button = $("createStudentForm").querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await request("/students",{
      method:"POST",
      body:JSON.stringify({
        name:$("newStudentName").value.trim(),
        email:$("newStudentEmail").value.trim(),
        password:$("newStudentPassword").value
      })
    });
    $("createStudentForm").reset();
    await loadStudents();
    notify(result.message);
  } catch(error) {
    notify(error.message);
  } finally {
    button.disabled = false;
  }
});

async function loadAttendanceForStudent() {
  const studentId = Number($("attendanceViewStudent").value);
  const container = $("adminAttendanceRecords");
  container.replaceChildren();
  if (!studentId) {
    container.textContent = "Select a student to view attendance.";
    return;
  }
  try {
    const data = await request(`/attendance?student_id=${studentId}`);
    if (!data.attendance?.length) {
      container.textContent = "No attendance records for this student.";
      return;
    }
    data.attendance.forEach(record => {
      const item = document.createElement("div");
      item.className = "record";
      item.textContent = `${record.subject} | ${record.date} | ${record.status}`;
      container.append(item);
    });
  } catch(error) {
    container.textContent = error.message;
  }
}

$("viewAttendanceButton").addEventListener("click",loadAttendanceForStudent);

$("noticeForm").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    await request("/notices", {
      method: "POST",
      body: JSON.stringify({
        title: $("noticeTitle").value.trim(),
        content: $("noticeContent").value.trim()
      })
    });
    $("noticeForm").reset();
    await loadNotices();
    notify("Notice published successfully.");
  } catch (error) {
    notify(error.message);
  }
});

$("eventForm").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    await request("/events", {
      method: "POST",
      body: JSON.stringify({
        title: $("eventTitle").value.trim(),
        description: $("eventDescription").value.trim(),
        event_date: $("eventDate").value
      })
    });
    $("eventForm").reset();
    await loadEvents();
    notify("Event created successfully.");
  } catch (error) {
    notify(error.message);
  }
});

$("attendanceForm").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    await request("/attendance", {
      method: "POST",
      body: JSON.stringify({
        student_id: Number($("attendanceStudentId").value),
        subject: $("attendanceSubject").value.trim(),
        date: $("attendanceDate").value,
        status: $("attendanceStatus").value
      })
    });
    $("attendanceForm").reset();
    notify("Attendance recorded successfully.");
  } catch (error) {
    notify(error.message);
  }
});

async function deleteNotice(id) {
  if (!confirm("Are you sure you want to delete this notice?")) return;
  try {
    await request(`/notices/${id}`, { method: "DELETE" });
    await loadNotices();
    notify("Notice deleted.");
  } catch (error) {
    notify(error.message);
  }
}

async function deleteEvent(id) {
  if (!confirm("Are you sure you want to delete this event?")) return;
  try {
    await request(`/events/${id}`, { method: "DELETE" });
    await loadEvents();
    notify("Event deleted.");
  } catch (error) {
    notify(error.message);
  }
}

async function deleteStudent(id) {
  if (!confirm("Are you sure you want to delete this student?")) return;
  try {
    await request(`/students/${id}`, { method: "DELETE" });
    await loadStudents();
    notify("Student deleted.");
  } catch (error) {
    notify(error.message);
  }
}

$("logoutButton").addEventListener("click", () => {
  authToken = null;
  currentUser = null;

  $("dashboard").classList.add("hidden");
  $("login").classList.remove("hidden");
  $("loginForm").reset();
  $("registerForm").reset();
  $("email").value = "";
  $("password").value = "";
  resendVerificationButton.hidden = true;
  setAuthMode("login");
  updateNavigation();

  $("home").scrollIntoView({ behavior: "smooth" });
  notify("You have signed out.");
});

// Smooth reveal animations for page sections.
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

updateNavigation();
