from pathlib import Path

def replace_once(file, old, new):
    p = Path(file)
    s = p.read_text(encoding="utf-8-sig")
    count = s.count(old)
    if count != 1:
        raise RuntimeError(f"{file}: expected one matching section, found {count}")
    p.write_text(s.replace(old, new, 1), encoding="utf-8")

# ---------- BACKEND ----------
p = Path("server.js")
s = p.read_text(encoding="utf-8-sig")

s = s.replace(
    'const jwt = require("jsonwebtoken");',
    'const jwt = require("jsonwebtoken");\nconst crypto = require("crypto");\nconst nodemailer = require("nodemailer");'
)

anchor = 'const adminEmail = "admin@campusconnect.com";'
migration = '''
// Safe migration: existing accounts remain verified.
const userColumns = db.prepare("PRAGMA table_info(users)").all();
if (!userColumns.some(column => column.name === "email_verified")) {
    db.exec("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1");
}

db.exec(`
CREATE TABLE IF NOT EXISTS email_verification_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
`);

const mailer = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: process.env.SMTP_SECURE === "true" || Number(process.env.SMTP_PORT) === 465,
    auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
    }
});

function makeVerificationToken(userId) {
    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;

    db.prepare("DELETE FROM email_verification_tokens WHERE user_id=?").run(userId);
    db.prepare(`
        INSERT INTO email_verification_tokens(user_id,token_hash,expires_at)
        VALUES(?,?,?)
    `).run(userId, tokenHash, expiresAt);

    return token;
}

async function sendVerificationEmail(user, token) {
    if (!process.env.SMTP_HOST || !process.env.SMTP_USER ||
        !process.env.SMTP_PASS || !process.env.APP_URL) {
        throw new Error("SMTP settings are incomplete");
    }

    const link = `${process.env.APP_URL.replace(/\\\\/$/, "")}/api/verify-email?token=${encodeURIComponent(token)}`;

    await mailer.sendMail({
        from: process.env.SMTP_USER,
        to: user.email,
        subject: "Verify your CampusConnect account",
        text: `Hello ${user.name}, verify your CampusConnect account using this link: ${link}\\nThis link expires in 24 hours.`,
        html: `
            <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:28px">
              <h2>Welcome to CampusConnect, ${user.name}!</h2>
              <p>Please verify your email address to activate your account.</p>
              <p><a href="${link}" style="display:inline-block;padding:13px 22px;background:#635bdb;color:white;text-decoration:none;border-radius:8px">Verify email address</a></p>
              <p>This link expires in 24 hours.</p>
            </div>
        `
    });
}

'''
if s.count(anchor) != 1:
    raise RuntimeError("Could not find admin seed section in server.js")
s = s.replace(anchor, migration + anchor, 1)

# Registration becomes email-verification based.
start = s.index('app.post("/api/register"')
end = s.index('\napp.post("/api/login"', start)

register = r'''app.post("/api/register", async (req,res) => {
    let newUserId = null;

    try {
        const {name,email,password} = req.body;
        const cleanName = String(name || "").trim();
        const cleanEmail = String(email || "").trim().toLowerCase();

        if (!cleanName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
            !password || password.length < 8) {
            return res.status(400).json({
                success:false,
                message:"Enter a valid email, name and password of at least 8 characters"
            });
        }

        const result = db.prepare(`
            INSERT INTO users(name,email,password,role,email_verified)
            VALUES(?,?,?,'student',0)
        `).run(cleanName,cleanEmail,bcrypt.hashSync(password,12));

        newUserId = Number(result.lastInsertRowid);
        const user = {id:newUserId,name:cleanName,email:cleanEmail};
        const token = makeVerificationToken(newUserId);

        try {
            await sendVerificationEmail(user,token);
        } catch (mailError) {
            console.error("Verification email failed:", mailError.message);
            db.prepare("DELETE FROM email_verification_tokens WHERE user_id=?").run(newUserId);
            db.prepare("DELETE FROM users WHERE id=?").run(newUserId);
            return res.status(503).json({
                success:false,
                message:"We could not send the verification email. Check the SMTP configuration and try again."
            });
        }

        res.status(201).json({
            success:true,
            message:"Account created. Check your email for the verification link."
        });
    } catch(error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({
                success:false,
                message:"Email already registered"
            });
        }

        console.error("Registration error:",error);
        res.status(500).json({success:false,message:"Registration failed"});
    }
});

app.get("/api/verify-email",(req,res) => {
    const token = String(req.query.token || "");

    if (!/^[a-f0-9]{64}$/i.test(token)) {
        return res.status(400).send("Invalid verification link.");
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const record = db.prepare(`
        SELECT user_id,expires_at FROM email_verification_tokens
        WHERE token_hash=?
    `).get(tokenHash);

    if (!record || record.expires_at < Date.now()) {
        if (record) {
            db.prepare("DELETE FROM email_verification_tokens WHERE token_hash=?").run(tokenHash);
        }
        return res.status(400).send("This verification link is invalid or expired. Please register again or request a new link.");
    }

    db.prepare("UPDATE users SET email_verified=1 WHERE id=?").run(record.user_id);
    db.prepare("DELETE FROM email_verification_tokens WHERE user_id=?").run(record.user_id);

    res.send("<!doctype html><html><head><meta charset='utf-8'><title>Email verified</title></head><body style='font-family:Arial;text-align:center;padding:60px'><h1>Email verified successfully!</h1><p>Your CampusConnect account is now active. You can close this page and sign in.</p><a href='/#login'>Go to CampusConnect login</a></body></html>");
});

app.post("/api/resend-verification",async (req,res) => {
    const email = String(req.body.email || "").trim().toLowerCase();
    const user = db.prepare("SELECT id,name,email,email_verified FROM users WHERE email=? AND role='student'").get(email);

    // Do not disclose whether an email address is registered.
    if (!user || user.email_verified) {
        return res.json({success:true,message:"If the account needs verification, an email will be sent."});
    }

    try {
        const token = makeVerificationToken(user.id);
        await sendVerificationEmail(user,token);
        res.json({success:true,message:"Verification email sent. Check your inbox."});
    } catch(error) {
        console.error("Resend verification failed:",error.message);
        res.status(503).json({success:false,message:"Could not send verification email. Try again later."});
    }
});
'''
s = s[:start] + register + s[end:]

# Require verified email at login.
old = '''    if (!user || !bcrypt.compareSync(password,user.password)) {
        return res.status(401).json({
            success:false,
            message:"Invalid email or password"
        });
    }

    const token = jwt.sign('''
new = '''    if (!user || !bcrypt.compareSync(password,user.password)) {
        return res.status(401).json({
            success:false,
            message:"Invalid email or password"
        });
    }

    if (user.role === "student" && !user.email_verified) {
        return res.status(403).json({
            success:false,
            message:"Please verify your email before signing in. You can request another verification email."
        });
    }

    const token = jwt.sign('''
if s.count(old) != 1:
    raise RuntimeError("Could not find login validation section")
s = s.replace(old,new,1)

# Add admin student creation route before student listing.
anchor = 'app.get("/api/students",authenticate,adminOnly,(req,res) => {'
admin_create = r'''app.post("/api/students",authenticate,adminOnly,async (req,res) => {
    try {
        const name = String(req.body.name || "").trim();
        const email = String(req.body.email || "").trim().toLowerCase();
        const password = String(req.body.password || "");

        if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
            return res.status(400).json({success:false,message:"Enter a name, valid email and password of at least 8 characters"});
        }

        const result = db.prepare(`
            INSERT INTO users(name,email,password,role,email_verified)
            VALUES(?,?,?,'student',0)
        `).run(name,email,bcrypt.hashSync(password,12));

        const id = Number(result.lastInsertRowid);
        try {
            const token = makeVerificationToken(id);
            await sendVerificationEmail({id,name,email},token);
        } catch(mailError) {
            db.prepare("DELETE FROM email_verification_tokens WHERE user_id=?").run(id);
            db.prepare("DELETE FROM users WHERE id=?").run(id);
            console.error("Student invitation email failed:",mailError.message);
            return res.status(503).json({success:false,message:"Student was not created because the verification email could not be sent."});
        }

        res.status(201).json({success:true,message:"Student created. A verification email was sent.",studentId:id});
    } catch(error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({success:false,message:"Email already registered"});
        }
        console.error("Admin student creation error:",error);
        res.status(500).json({success:false,message:"Could not create student"});
    }
});

'''
if s.count(anchor) != 1:
    raise RuntimeError("Could not find student list route")
s = s.replace(anchor,admin_create+anchor,1)

s = s.replace(
    "SELECT id,name,email FROM users",
    "SELECT id,name,email,email_verified FROM users"
)

p.write_text(s,encoding="utf-8")

# ---------- FRONTEND HTML ----------
replace_once(
    "public/index.html",
    '<hr><h3>Student records</h3><div id="studentList"></div>',
    '''<hr><h3>Add a student</h3>
      <form id="createStudentForm">
        <input id="newStudentName" placeholder="Student full name" required>
        <input id="newStudentEmail" type="email" placeholder="Student email address" required>
        <input id="newStudentPassword" type="password" minlength="8" placeholder="Temporary password (8+ characters)" required>
        <button class="button primary-button" type="submit">Add student →</button>
      </form>
      <hr><h3>Student records</h3><div id="studentList"></div>'''
)

replace_once(
    "public/index.html",
    '<form id="attendanceForm"><input id="attendanceStudentId" type="number" placeholder="Student ID" required><input id="attendanceSubject" placeholder="Subject" required><label for="attendanceDate">Date</label><input id="attendanceDate" type="date" required><select id="attendanceStatus"><option>Present</option><option>Absent</option></select><button class="button primary-button">Save attendance →</button></form>',
    '''<form id="attendanceForm">
        <label for="attendanceStudentId">Select student</label>
        <select id="attendanceStudentId" required><option value="">Loading students...</option></select>
        <input id="attendanceSubject" placeholder="Subject" required>
        <label for="attendanceDate">Date</label><input id="attendanceDate" type="date" required>
        <select id="attendanceStatus"><option>Present</option><option>Absent</option></select>
        <button class="button primary-button">Save attendance →</button>
      </form>
      <hr><h3>View student attendance</h3>
      <select id="attendanceViewStudent"><option value="">Select a student</option></select>
      <button id="viewAttendanceButton" type="button" class="button secondary-button">View records</button>
      <div id="adminAttendanceRecords"></div>'''
)

# ---------- FRONTEND JAVASCRIPT ----------
p = Path("public/script.js")
js = p.read_text(encoding="utf-8-sig")

old = '''    $("registerForm").reset();
    setAuthMode("login");
    $("email").value = registeredEmail;
    message("Account created successfully. Please sign in.", "success");'''
new = '''    $("registerForm").reset();
    setAuthMode("login");
    $("email").value = registeredEmail;
    message("Account created. Check your inbox and verify your email before signing in.", "success");'''
if js.count(old) != 1:
    raise RuntimeError("Could not find registration success UI")
js = js.replace(old,new,1)

old = '''$("loginForm").addEventListener("submit", async event => {'''
# Insert resend verification link after login form's message area using dynamic link creation.
insert = '''// Allow students to request another verification email after a failed unverified login.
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

'''
if js.count(old) != 1:
    raise RuntimeError("Could not find login form listener")
js = js.replace(old,insert+old,1)

old = '''  } catch (error) {
    message(error.message);
  } finally {
    button.disabled = false;
    button.innerHTML = 'Sign in to portal <span>→</span>';
  }
});

function showDashboard()'''
new = '''  } catch (error) {
    message(error.message);
    resendVerificationButton.hidden = !error.message.toLowerCase().includes("verify your email");
  } finally {
    button.disabled = false;
    button.innerHTML = 'Sign in to portal <span>→</span>';
  }
});

function showDashboard()'''
if js.count(old) != 1:
    raise RuntimeError("Could not find login error handler")
js = js.replace(old,new,1)

# Populate student dropdowns and display verification status.
old = '''  if (!data.students?.length) {
    container.textContent = "No students registered.";
    return;
  }

  data.students.forEach(student => {'''
new = '''  const attendanceSelect = $("attendanceStudentId");
  const viewSelect = $("attendanceViewStudent");
  attendanceSelect.replaceChildren(new Option("Select a student",""));
  viewSelect.replaceChildren(new Option("Select a student",""));

  if (!data.students?.length) {
    container.textContent = "No students registered.";
    return;
  }

  data.students.forEach(student => {
    attendanceSelect.add(new Option(`${student.name} (ID: ${student.id})`,student.id));
    viewSelect.add(new Option(`${student.name} (ID: ${student.id})`,student.id));'''
if js.count(old) != 1:
    raise RuntimeError("Could not find student list rendering")
js = js.replace(old,new,1)

old = '''    email.textContent = `${student.email} | ID: ${student.id}`;'''
new = '''    email.textContent = `${student.email} | ID: ${student.id} | ${student.email_verified ? "Verified" : "Unverified"}`;'''
if js.count(old) != 1:
    raise RuntimeError("Could not find student email display")
js = js.replace(old,new,1)

# Admin can add students.
anchor = '$("noticeForm").addEventListener("submit", async event => {'
create_student_js = '''$("createStudentForm").addEventListener("submit",async event => {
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

'''
if js.count(anchor) != 1:
    raise RuntimeError("Could not find notice form listener")
js = js.replace(anchor,create_student_js+anchor,1)

p.write_text(js,encoding="utf-8")

print("CampusConnect feature patch applied.")
