require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const nodemailer = require("nodemailer");
const rateLimit = require("express-rate-limit");

const app = express();
const PORT = process.env.PORT || 5000;

app.set("trust proxy", 1);

if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET missing");
}

const dbPath = process.env.DB_PATH || path.join(__dirname, "database", "campusconnect.db");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

const defaultOrigins = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`];
const configuredOrigins = (process.env.CORS_ORIGIN || process.env.APP_URL || "")
    .split(",")
    .map(origin => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
const allowedOrigins = configuredOrigins.length > 0 ? configuredOrigins : defaultOrigins;

app.use(cors({
    origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin.replace(/\/+$/, ""))) {
            return callback(null, true);
        }
        const corsError = new Error("CORS origin not allowed");
        corsError.status = 403;
        return callback(corsError);
    }
}));
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

db.exec(`
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','student'))
);

CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL,
    date TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('Present','Absent')),
    FOREIGN KEY(student_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    event_date TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`);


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

function escapeHtml(value) {
    return String(value || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

async function sendVerificationEmail(user, token) {
    if (!process.env.SMTP_HOST || !process.env.SMTP_USER ||
        !process.env.SMTP_PASS || !process.env.APP_URL) {
        throw new Error("SMTP settings are incomplete");
    }

    const link = `${process.env.APP_URL.replace(/\/+$/, "")}/api/verify-email?token=${encodeURIComponent(token)}`;
    const safeName = escapeHtml(user.name);
    const safeLink = escapeHtml(link);

    await mailer.sendMail({
        from: process.env.SMTP_USER,
        to: user.email,
        subject: "Verify your CampusConnect account",
        text: `Hello ${user.name}, verify your CampusConnect account using this link: ${link}\nThis link expires in 24 hours.`,
        html: `
            <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:28px">
              <h2>Welcome to CampusConnect, ${safeName}!</h2>
              <p>Please verify your email address to activate your account.</p>
              <p><a href="${safeLink}" style="display:inline-block;padding:13px 22px;background:#635bdb;color:white;text-decoration:none;border-radius:8px">Verify email address</a></p>
              <p>This link expires in 24 hours.</p>
            </div>
        `
    });
}

const adminEmail = (process.env.ADMIN_EMAIL || "admin@campusconnect.com").trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD || "";

if (!db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get() &&
    !db.prepare("SELECT id FROM users WHERE email=?").get(adminEmail)) {
    if (adminPassword.length >= 8) {
        db.prepare(`
            INSERT INTO users(name,email,password,role,email_verified)
            VALUES(?,?,?,?,1)
        `).run(
            "Campus Administrator",
            adminEmail,
            bcrypt.hashSync(adminPassword, 12),
            "admin"
        );
    } else {
        console.warn("No admin account exists and ADMIN_PASSWORD (8+ chars) is not set; skipping initial admin seed.");
    }
}

const authLimiter = rateLimit({
    windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000),
    limit: Number(process.env.RATE_LIMIT_MAX || 20),
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many authentication attempts. Please try again later."
    }
});

function authenticate(req,res,next) {
    const header = req.headers.authorization;

    if (!header || !header.startsWith("Bearer ")) {
        return res.status(401).json({success:false,message:"Login required"});
    }

    try {
        req.user = jwt.verify(
            header.split(" ")[1],
            process.env.JWT_SECRET
        );
        next();
    } catch {
        res.status(401).json({success:false,message:"Invalid token"});
    }
}

function adminOnly(req,res,next) {
    if (req.user.role !== "admin") {
        return res.status(403).json({
            success:false,
            message:"Admin access required"
        });
    }
    next();
}

app.get("/api/health",(req,res) => {
    res.json({
        success:true,
        project:"CampusConnect",
        message:"Backend and SQLite database running"
    });
});

app.post("/api/register", authLimiter, async (req,res) => {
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

app.post("/api/resend-verification", authLimiter, async (req,res) => {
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

app.post("/api/login", authLimiter, (req,res) => {
    const {email,password} = req.body;

    if (!email || !password) {
        return res.status(400).json({
            success:false,
            message:"Email and password required"
        });
    }

    const user = db.prepare(
        "SELECT * FROM users WHERE email=?"
    ).get(email.trim().toLowerCase());

    if (!user || !bcrypt.compareSync(password,user.password)) {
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

    const token = jwt.sign(
        {id:user.id,role:user.role,name:user.name},
        process.env.JWT_SECRET,
        {expiresIn:"2h"}
    );

    res.json({
        success:true,
        token,
        user:{
            id:user.id,
            name:user.name,
            email:user.email,
            role:user.role
        }
    });
});

app.get("/api/me",authenticate,(req,res) => {
    const user = db.prepare(
        "SELECT id,name,email,role FROM users WHERE id=?"
    ).get(req.user.id);

    if (!user) return res.status(404).json({message:"User not found"});

    res.json({success:true,user});
});

app.post("/api/students",authenticate,adminOnly,async (req,res) => {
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

app.get("/api/students",authenticate,adminOnly,(req,res) => {
    const students = db.prepare(`
        SELECT id,name,email,email_verified FROM users
        WHERE role='student' ORDER BY id DESC
    `).all();

    res.json({success:true,students});
});

app.delete("/api/students/:id",authenticate,adminOnly,(req,res) => {
    const id = Number(req.params.id);

    const remove = db.transaction(() => {
        db.prepare("DELETE FROM attendance WHERE student_id=?").run(id);
        return db.prepare(
            "DELETE FROM users WHERE id=? AND role='student'"
        ).run(id);
    });

    const result = remove();

    if (!result.changes) {
        return res.status(404).json({message:"Student not found"});
    }

    res.json({success:true,message:"Student deleted"});
});

app.post("/api/attendance",authenticate,adminOnly,(req,res) => {
    const {student_id,subject,date,status} = req.body;

    if (!Number.isInteger(student_id) || !subject || !date ||
        !["Present","Absent"].includes(status)) {
        return res.status(400).json({message:"Invalid attendance data"});
    }

    const student = db.prepare(
        "SELECT id FROM users WHERE id=? AND role='student'"
    ).get(student_id);

    if (!student) {
        return res.status(404).json({message:"Student not found"});
    }

    db.prepare(`
        INSERT INTO attendance(student_id,subject,date,status)
        VALUES(?,?,?,?)
    `).run(student_id,subject,date,status);

    res.status(201).json({success:true,message:"Attendance saved"});
});

app.get("/api/attendance",authenticate,(req,res) => {
    let studentId = req.user.id;

    if (req.user.role === "admin") {
        studentId = Number(req.query.student_id);

        if (!Number.isInteger(studentId)) {
            return res.status(400).json({message:"Provide student_id"});
        }
    }

    const attendance = db.prepare(`
        SELECT * FROM attendance
        WHERE student_id=? ORDER BY date DESC
    `).all(studentId);

    res.json({success:true,attendance});
});

app.get("/api/notices",authenticate,(req,res) => {
    const notices = db.prepare(
        "SELECT * FROM notices ORDER BY created_at DESC"
    ).all();

    res.json({success:true,notices});
});

app.post("/api/notices",authenticate,adminOnly,(req,res) => {
    const {title,content} = req.body;

    if (!title || !content) {
        return res.status(400).json({message:"Enter title and content"});
    }

    const result = db.prepare(`
        INSERT INTO notices(title,content) VALUES(?,?)
    `).run(title.trim(),content.trim());

    res.status(201).json({
        success:true,
        message:"Notice published",
        id:result.lastInsertRowid
    });
});

app.delete("/api/notices/:id",authenticate,adminOnly,(req,res) => {
    const result = db.prepare(
        "DELETE FROM notices WHERE id=?"
    ).run(Number(req.params.id));

    if (!result.changes) {
        return res.status(404).json({message:"Notice not found"});
    }

    res.json({success:true,message:"Notice deleted"});
});

app.get("/api/events",authenticate,(req,res) => {
    const events = db.prepare(
        "SELECT * FROM events ORDER BY event_date ASC"
    ).all();

    res.json({success:true,events});
});

app.post("/api/events",authenticate,adminOnly,(req,res) => {
    const {title,description,event_date} = req.body;

    if (!title || !description || !event_date) {
        return res.status(400).json({message:"Complete event details"});
    }

    const result = db.prepare(`
        INSERT INTO events(title,description,event_date)
        VALUES(?,?,?)
    `).run(title.trim(),description.trim(),event_date);

    res.status(201).json({
        success:true,
        message:"Event created",
        id:result.lastInsertRowid
    });
});

app.delete("/api/events/:id",authenticate,adminOnly,(req,res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({success:false,message:"Invalid event ID"});
    }

    const result = db.prepare(
        "DELETE FROM events WHERE id=?"
    ).run(id);

    if (!result.changes) {
        return res.status(404).json({success:false,message:"Event not found"});
    }

    res.json({success:true,message:"Event deleted"});
});

app.use("/api",(req,res) => {
    res.status(404).json({success:false,message:"API not found"});
});

app.use((err,req,res,next) => {
    if (err.status === 403) {
        return res.status(403).json({success:false,message:err.message});
    }
    console.error(err);
    res.status(500).json({success:false,message:"Internal server error"});
});

app.listen(PORT,() => {
    console.log("==================================");
    console.log(" CAMPUSCONNECT SMART CAMPUS PORTAL");
    console.log("==================================");
    console.log(`Server: http://localhost:${PORT}`);
    console.log(`Health: http://localhost:${PORT}/api/health`);
});
