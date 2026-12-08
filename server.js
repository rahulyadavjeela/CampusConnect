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
const DEFAULT_STUDENT_PASSWORD = process.env.DEFAULT_STUDENT_PASSWORD || "123456789";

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
if (!process.env.CORS_ORIGIN && configuredOrigins.length === 1) {
    if (configuredOrigins[0] === `http://localhost:${PORT}`) {
        configuredOrigins.push(`http://127.0.0.1:${PORT}`);
    } else if (configuredOrigins[0] === `http://127.0.0.1:${PORT}`) {
        configuredOrigins.push(`http://localhost:${PORT}`);
    }
}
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

// ==================================================
// DATABASE SCHEMA & SAFE MIGRATIONS
// ==================================================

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

CREATE TABLE IF NOT EXISTS app_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`);

// Safe migration: users.email_verified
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

CREATE TABLE IF NOT EXISTS subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS enrollments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    subject_id INTEGER NOT NULL,
    enrolled_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(student_id, subject_id),
    FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(subject_id) REFERENCES subjects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notice_subjects (
    notice_id INTEGER NOT NULL,
    subject_id INTEGER NOT NULL,
    PRIMARY KEY(notice_id, subject_id),
    FOREIGN KEY(notice_id) REFERENCES notices(id) ON DELETE CASCADE,
    FOREIGN KEY(subject_id) REFERENCES subjects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS event_subjects (
    event_id INTEGER NOT NULL,
    subject_id INTEGER NOT NULL,
    PRIMARY KEY(event_id, subject_id),
    FOREIGN KEY(event_id) REFERENCES events(id) ON DELETE CASCADE,
    FOREIGN KEY(subject_id) REFERENCES subjects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    admin_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    details TEXT NOT NULL,
    affected_count INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(admin_id) REFERENCES users(id)
);
`);

// Safe attendance migration
const attendanceColumns = db.prepare("PRAGMA table_info(attendance)").all();
if (!attendanceColumns.some(column => column.name === "subject_id")) {
    db.exec("ALTER TABLE attendance ADD COLUMN subject_id INTEGER REFERENCES subjects(id)");
}
if (!attendanceColumns.some(column => column.name === "created_at")) {
    db.exec("ALTER TABLE attendance ADD COLUMN created_at DATETIME");
}
if (!attendanceColumns.some(column => column.name === "updated_at")) {
    db.exec("ALTER TABLE attendance ADD COLUMN updated_at DATETIME");
}
if (!attendanceColumns.some(column => column.name === "start_time")) {
    db.exec("ALTER TABLE attendance ADD COLUMN start_time TEXT DEFAULT ''");
}
if (!attendanceColumns.some(column => column.name === "end_time")) {
    db.exec("ALTER TABLE attendance ADD COLUMN end_time TEXT DEFAULT ''");
}
db.exec(`
UPDATE attendance
SET created_at = COALESCE(created_at, CURRENT_TIMESTAMP),
    updated_at = COALESCE(updated_at, CURRENT_TIMESTAMP),
    start_time = COALESCE(start_time, ''),
    end_time = COALESCE(end_time, '');
`);

// Safe notices migration
const noticeColumns = db.prepare("PRAGMA table_info(notices)").all();
if (!noticeColumns.some(c => c.name === "publication_date")) {
    db.exec("ALTER TABLE notices ADD COLUMN publication_date TEXT");
}
if (!noticeColumns.some(c => c.name === "expiry_date")) {
    db.exec("ALTER TABLE notices ADD COLUMN expiry_date TEXT");
}
if (!noticeColumns.some(c => c.name === "audience_type")) {
    db.exec("ALTER TABLE notices ADD COLUMN audience_type TEXT NOT NULL DEFAULT 'all'");
}
if (!noticeColumns.some(c => c.name === "category")) {
    db.exec("ALTER TABLE notices ADD COLUMN category TEXT NOT NULL DEFAULT 'General'");
}
if (!noticeColumns.some(c => c.name === "priority")) {
    db.exec("ALTER TABLE notices ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'");
}
if (!noticeColumns.some(c => c.name === "is_published")) {
    db.exec("ALTER TABLE notices ADD COLUMN is_published INTEGER NOT NULL DEFAULT 1");
}
if (!noticeColumns.some(c => c.name === "updated_at")) {
    db.exec("ALTER TABLE notices ADD COLUMN updated_at DATETIME");
}
db.exec(`
UPDATE notices
SET publication_date = COALESCE(publication_date, substr(created_at, 1, 10), date('now', 'localtime')),
    updated_at = COALESCE(updated_at, created_at, CURRENT_TIMESTAMP);
`);

// Safe events migration
const eventColumns = db.prepare("PRAGMA table_info(events)").all();
if (!eventColumns.some(c => c.name === "start_time")) {
    db.exec("ALTER TABLE events ADD COLUMN start_time TEXT DEFAULT ''");
}
if (!eventColumns.some(c => c.name === "end_time")) {
    db.exec("ALTER TABLE events ADD COLUMN end_time TEXT DEFAULT ''");
}
if (!eventColumns.some(c => c.name === "venue")) {
    db.exec("ALTER TABLE events ADD COLUMN venue TEXT DEFAULT ''");
}
if (!eventColumns.some(c => c.name === "category")) {
    db.exec("ALTER TABLE events ADD COLUMN category TEXT NOT NULL DEFAULT 'General'");
}
if (!eventColumns.some(c => c.name === "audience_type")) {
    db.exec("ALTER TABLE events ADD COLUMN audience_type TEXT NOT NULL DEFAULT 'all'");
}
if (!eventColumns.some(c => c.name === "is_published")) {
    db.exec("ALTER TABLE events ADD COLUMN is_published INTEGER NOT NULL DEFAULT 1");
}
if (!eventColumns.some(c => c.name === "updated_at")) {
    db.exec("ALTER TABLE events ADD COLUMN updated_at DATETIME");
}
db.exec(`
UPDATE events
SET updated_at = COALESCE(updated_at, created_at, CURRENT_TIMESTAMP);
`);

const INITIAL_SUBJECTS = [
    { code: "DSA", name: "Data Structures and Algorithms", description: "Arrays, trees, graphs, sorting, and algorithmic complexity." },
    { code: "DBMS", name: "Database Management Systems", description: "Relational algebra, SQL, normalization, transactions, and indexing." },
    { code: "OS", name: "Operating Systems", description: "Processes, threads, CPU scheduling, memory, and file systems." },
    { code: "CN", name: "Computer Networks", description: "OSI/TCP-IP layers, routing, transport protocols, and network security." },
    { code: "SE", name: "Software Engineering", description: "SDLC, agile methodology, testing, architecture, and maintenance." }
];

const insertSubjectStmt = db.prepare(`
    INSERT OR IGNORE INTO subjects(code, name, description)
    VALUES(?, ?, ?)
`);
for (const subj of INITIAL_SUBJECTS) {
    insertSubjectStmt.run(subj.code, subj.name, subj.description);
}

// Backfill subject_id on legacy attendance rows where matching subject exists.
const allSubjectsForBackfill = db.prepare("SELECT id, code, name FROM subjects").all();
const legacyRows = db.prepare("SELECT id, subject FROM attendance WHERE subject_id IS NULL").all();
const updateLegacySubjStmt = db.prepare("UPDATE attendance SET subject_id = ? WHERE id = ?");
for (const row of legacyRows) {
    const raw = String(row.subject || "").trim().toLowerCase();
    const matched = allSubjectsForBackfill.find(s =>
        s.code.toLowerCase() === raw ||
        s.name.toLowerCase() === raw ||
        (raw === "networks" && s.code === "CN") ||
        (raw === "algorithms" && s.code === "DSA") ||
        (raw === "database" && s.code === "DBMS")
    );
    if (matched) {
        updateLegacySubjStmt.run(matched.id, row.id);
    }
}

// Indexes for uniqueness and filtered queries
db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_unique_session
ON attendance(student_id, subject_id, date)
WHERE subject_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(date);
CREATE INDEX IF NOT EXISTS idx_attendance_subject_date ON attendance(subject_id, date);
CREATE INDEX IF NOT EXISTS idx_attendance_student ON attendance(student_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_subject ON enrollments(subject_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_student ON enrollments(student_id);
CREATE INDEX IF NOT EXISTS idx_notices_pub_date ON notices(publication_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_date ON events(event_date ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC, id DESC);
`);

function enrollStudentInSubjects(studentId, subjectIds = null) {
    const targets = Array.isArray(subjectIds) && subjectIds.length > 0
        ? subjectIds
        : db.prepare("SELECT id FROM subjects").all().map(s => s.id);
    const stmt = db.prepare("INSERT OR IGNORE INTO enrollments(student_id, subject_id) VALUES(?, ?)");
    for (const sid of targets) {
        stmt.run(studentId, sid);
    }
}

const DEFAULT_STUDENT_PROFILES = [
    ["Aarav Sharma", "aarav.sharma01@gmail.com"],
    ["Rahul Verma", "rahul.verma02@gmail.com"],
    ["Priya Singh", "priya.singh03@gmail.com"],
    ["Arjun Kumar", "arjun.kumar04@gmail.com"],
    ["Sneha Reddy", "sneha.reddy05@gmail.com"],
    ["Karan Mehta", "karan.mehta06@gmail.com"],
    ["Ananya Patel", "ananya.patel07@gmail.com"],
    ["Rohit Yadav", "rohit.yadav08@gmail.com"],
    ["Neha Gupta", "neha.gupta09@gmail.com"],
    ["Aditya Mishra", "aditya.mishra10@gmail.com"],
    ["Ishita Nair", "ishita.nair11@gmail.com"],
    ["Rohan Deshmukh", "rohan.deshmukh12@gmail.com"],
    ["Kavya Iyer", "kavya.iyer13@gmail.com"],
    ["Kabir Malhotra", "kabir.malhotra14@gmail.com"],
    ["Meera Joshi", "meera.joshi15@gmail.com"],
    ["Siddharth Rao", "siddharth.rao16@gmail.com"],
    ["Pooja Chauhan", "pooja.chauhan17@gmail.com"],
    ["Karthik Menon", "karthik.menon18@gmail.com"],
    ["Tanvi Bansal", "tanvi.bansal19@gmail.com"],
    ["Pranav Kulkarni", "pranav.kulkarni20@gmail.com"],
    ["Riya Kapoor", "riya.kapoor21@gmail.com"],
    ["Varun Tiwari", "varun.tiwari22@gmail.com"],
    ["Shreya Agarwal", "shreya.agarwal23@gmail.com"],
    ["Nikhil Saxena", "nikhil.saxena24@gmail.com"],
    ["Divya Pillai", "divya.pillai25@gmail.com"],
    ["Harsh Vardhan", "harsh.vardhan26@gmail.com"],
    ["Aditi Chatterjee", "aditi.chatterjee27@gmail.com"],
    ["Devansh Jain", "devansh.jain28@gmail.com"],
    ["Nandini Bose", "nandini.bose29@gmail.com"],
    ["Vivek Thakur", "vivek.thakur30@gmail.com"]
];

function getMetadata(key) {
    const row = db.prepare("SELECT value FROM app_metadata WHERE key=?").get(key);
    return row ? row.value : null;
}

function setMetadata(key, value) {
    db.prepare(`
        INSERT INTO app_metadata(key, value, updated_at)
        VALUES(?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP
    `).run(key, String(value));
}

function initializeAcademicData() {
    const initialSubjects = db.prepare("SELECT id, code FROM subjects WHERE code IN ('DSA','DBMS','OS','CN','SE')").all();
    const initialIds = initialSubjects.map(s => s.id);
    const subjectByCode = Object.fromEntries(initialSubjects.map(s => [s.code, s.id]));

    if (process.env.SEED_DEMO_STUDENTS !== "false") {
        // One-time initial enrollment of pre-existing students into the 5 initial subjects
        if (!getMetadata("initial_enrollments_v1")) {
            const existingStudents = db.prepare("SELECT id FROM users WHERE role='student'").all();
            for (const st of existingStudents) {
                enrollStudentInSubjects(st.id, initialIds);
            }
            setMetadata("initial_enrollments_v1", "done");
        }

        const currentStudentCount = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='student'").get().count;
        if (currentStudentCount < 30) {
            const defaultHash = bcrypt.hashSync(DEFAULT_STUDENT_PASSWORD, 10);
            const checkEmailStmt = db.prepare("SELECT id FROM users WHERE email=?");
            const insertStudentStmt = db.prepare(`
                INSERT INTO users(name, email, password, role, email_verified)
                VALUES(?, ?, ?, 'student', 1)
            `);

            const seedTx = db.transaction(() => {
                let count = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='student'").get().count;
                for (let i = 0; i < DEFAULT_STUDENT_PROFILES.length && count < 30; i++) {
                    const [name, email] = DEFAULT_STUDENT_PROFILES[i];
                    if (checkEmailStmt.get(email)) continue;
                    const res = insertStudentStmt.run(name, email, defaultHash);
                    enrollStudentInSubjects(Number(res.lastInsertRowid), initialIds);
                    count++;
                }
            });
            seedTx();
        }
    }

    // One-time safe migration: apply default password hash ONLY to student accounts (never touch admin!)
    if (!getMetadata("student_default_password_v1")) {
        const studentHash = bcrypt.hashSync(DEFAULT_STUDENT_PASSWORD, 10);
        const updateStudentsTx = db.transaction(() => {
            const res = db.prepare(`
                UPDATE users
                SET password = ?, email_verified = 1
                WHERE role = 'student'
            `).run(studentHash);
            setMetadata("student_default_password_v1", String(res.changes));
            return res.changes;
        });
        updateStudentsTx();
    }

    // One-time academic notices seed
    if (process.env.SEED_DEMO_CONTENT !== "false" && !getMetadata("demo_notices_v1")) {
        const today = new Date().toISOString().slice(0, 10);
        const demoNotices = [
            {
                title: "DSA: Assignment submission and coding practice schedule",
                content: "Submit DSA Assignment 3 (Trees & Graphs) by Friday 5:00 PM. Weekly coding lab practice runs Tuesday and Thursday.",
                category: "DSA",
                priority: "normal",
                audience_type: "subjects",
                subjectCodes: ["DSA"]
            },
            {
                title: "DBMS: SQL practical examination announcement",
                content: "DBMS SQL practical examination covering joins, subqueries, and transactions will be held in Database Lab 2.",
                category: "DBMS",
                priority: "important",
                audience_type: "subjects",
                subjectCodes: ["DBMS"]
            },
            {
                title: "OS: Operating Systems laboratory assessment",
                content: "OS Lab evaluation on CPU scheduling algorithms and synchronization primitives is scheduled next week.",
                category: "OS",
                priority: "normal",
                audience_type: "subjects",
                subjectCodes: ["OS"]
            },
            {
                title: "CN: Computer Networks internal assessment schedule",
                content: "Internal quiz on TCP/IP, subnetting, and routing protocols will take place during the Monday lecture slot.",
                category: "CN",
                priority: "important",
                audience_type: "subjects",
                subjectCodes: ["CN"]
            },
            {
                title: "SE: Software Engineering project review announcement",
                content: "Phase-2 architecture and UML walkthrough reviews for Software Engineering teams begin next Wednesday.",
                category: "SE",
                priority: "normal",
                audience_type: "subjects",
                subjectCodes: ["SE"]
            },
            {
                title: "General: Important academic attendance reminder",
                content: "Students must maintain at least 75% attendance across all enrolled subjects to remain eligible for semester examinations.",
                category: "General",
                priority: "urgent",
                audience_type: "all",
                subjectCodes: []
            }
        ];

        const insNotice = db.prepare(`
            INSERT INTO notices(title, content, publication_date, audience_type, category, priority, is_published)
            VALUES(?, ?, ?, ?, ?, ?, 1)
        `);
        const insNoticeSubj = db.prepare("INSERT OR IGNORE INTO notice_subjects(notice_id, subject_id) VALUES(?, ?)");

        const noticeSeedTx = db.transaction(() => {
            for (const n of demoNotices) {
                const res = insNotice.run(n.title, n.content, today, n.audience_type, n.category, n.priority);
                const nid = Number(res.lastInsertRowid);
                for (const code of n.subjectCodes) {
                    if (subjectByCode[code]) insNoticeSubj.run(nid, subjectByCode[code]);
                }
            }
            setMetadata("demo_notices_v1", String(demoNotices.length));
        });
        noticeSeedTx();
    }

    // One-time campus events seed
    if (process.env.SEED_DEMO_CONTENT !== "false" && !getMetadata("demo_events_v1")) {
        const now = Date.now();
        const fmt = days => new Date(now + days * 86400000).toISOString().slice(0, 10);
        const demoEvents = [
            {
                title: "DSA Algorithmic Coding Sprint",
                description: "Competitive programming practice session covering dynamic programming and graph traversal.",
                event_date: fmt(5),
                start_time: "10:00",
                end_time: "13:00",
                venue: "Innovation Lab 301",
                category: "Competition",
                audience_type: "subjects",
                subjectCodes: ["DSA"]
            },
            {
                title: "DBMS Indexing & SQL Tuning Workshop",
                description: "Hands-on query optimization workshop with B-trees and SQLite/PostgreSQL execution plans.",
                event_date: fmt(9),
                start_time: "14:00",
                end_time: "16:30",
                venue: "Computer Center Lab 2",
                category: "Workshop",
                audience_type: "subjects",
                subjectCodes: ["DBMS"]
            },
            {
                title: "OS & Systems Engineering Seminar",
                description: "Industry guest seminar on Linux process scheduling, containers, and memory isolation.",
                event_date: fmt(14),
                start_time: "11:00",
                end_time: "12:30",
                venue: "Main Auditorium",
                category: "Seminar",
                audience_type: "subjects",
                subjectCodes: ["OS", "CN"]
            },
            {
                title: "Campus Annual Project Expo",
                description: "Open demonstration of student software engineering and cloud DevOps capstone projects.",
                event_date: fmt(20),
                start_time: "09:30",
                end_time: "17:00",
                venue: "Central Atrium",
                category: "Academic",
                audience_type: "all",
                subjectCodes: []
            },
            {
                title: "Semester Kickoff Orientation (Completed)",
                description: "Introductory campus orientation and academic calendar briefing.",
                event_date: fmt(-10),
                start_time: "09:00",
                end_time: "11:00",
                venue: "Seminar Hall A",
                category: "General",
                audience_type: "all",
                subjectCodes: []
            }
        ];

        const insEvent = db.prepare(`
            INSERT INTO events(title, description, event_date, start_time, end_time, venue, category, audience_type, is_published)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1)
        `);
        const insEventSubj = db.prepare("INSERT OR IGNORE INTO event_subjects(event_id, subject_id) VALUES(?, ?)");

        const eventSeedTx = db.transaction(() => {
            for (const ev of demoEvents) {
                const res = insEvent.run(ev.title, ev.description, ev.event_date, ev.start_time, ev.end_time, ev.venue, ev.category, ev.audience_type);
                const eid = Number(res.lastInsertRowid);
                for (const code of ev.subjectCodes) {
                    if (subjectByCode[code]) insEventSubj.run(eid, subjectByCode[code]);
                }
            }
            setMetadata("demo_events_v1", String(demoEvents.length));
        });
        eventSeedTx();
    }

    // One-time cleanup of legacy "Demo" labels from existing notices and events without deleting rows
    if (!getMetadata("clean_demo_labels_v1")) {
        const cleanText = str => String(str || "")
            .replace(/^\[?Demo Notice\]?\s*:?\s*/i, "")
            .replace(/^\[?Demo Event\]?\s*:?\s*/i, "")
            .replace(/^\[?Demo\]?\s*:?\s*/i, "")
            .replace(/\bDemo\b/gi, "")
            .replace(/\s{2,}/g, " ")
            .trim();

        const cleanTx = db.transaction(() => {
            const updN = db.prepare("UPDATE notices SET title=?, content=?, updated_at=CURRENT_TIMESTAMP WHERE id=?");
            for (const n of db.prepare("SELECT id, title, content FROM notices").all()) {
                const nt = cleanText(n.title);
                const nc = cleanText(n.content);
                if (nt !== n.title || nc !== n.content) updN.run(nt, nc, n.id);
            }
            const updE = db.prepare("UPDATE events SET title=?, description=?, updated_at=CURRENT_TIMESTAMP WHERE id=?");
            for (const ev of db.prepare("SELECT id, title, description FROM events").all()) {
                const et = cleanText(ev.title);
                const ed = cleanText(ev.description);
                if (et !== ev.title || ed !== ev.description) updE.run(et, ed, ev.id);
            }
            setMetadata("clean_demo_labels_v1", "done");
        });
        cleanTx();
    }
}

initializeAcademicData();

// ==================================================
// MAILER & SECURITY HELPERS
// ==================================================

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

function isValidIsoDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(value || "").trim());
}

function calcPercentage(present, total) {
    if (!total) return 0;
    return Number(((present / total) * 100).toFixed(1));
}

function escapeCsvCell(value) {
    let str = String(value ?? "");
    if (/^[=+\-@\t\r]/.test(str)) {
        str = "'" + str;
    }
    if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

const insertAuditStmt = db.prepare(`
    INSERT INTO audit_logs(admin_id, admin_email, action, target_type, details, affected_count)
    VALUES(?, ?, ?, ?, ?, ?)
`);

function logAdminAction(req, action, targetType, details, affectedCount = 0) {
    const adminRow = db.prepare("SELECT email FROM users WHERE id=?").get(req.user.id);
    const adminMail = adminRow ? adminRow.email : `admin#${req.user.id}`;
    insertAuditStmt.run(req.user.id, adminMail, action, targetType, details, affectedCount);
}

// ==================================================
// HEALTH & AUTHENTICATION ROUTES
// ==================================================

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
        enrollStudentInSubjects(newUserId);
        const user = {id:newUserId,name:cleanName,email:cleanEmail};
        const token = makeVerificationToken(newUserId);

        try {
            await sendVerificationEmail(user,token);
        } catch (mailError) {
            console.error("Verification email failed:", mailError.message);
            db.prepare("DELETE FROM email_verification_tokens WHERE user_id=?").run(newUserId);
            db.prepare("DELETE FROM enrollments WHERE student_id=?").run(newUserId);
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
        "SELECT id,name,email,role,email_verified FROM users WHERE id=?"
    ).get(req.user.id);

    if (!user) return res.status(404).json({success:false,message:"User not found"});

    const enrolledSubjects = user.role === "student"
        ? db.prepare(`
            SELECT s.id, s.code, s.name
            FROM enrollments e
            JOIN subjects s ON s.id = e.subject_id
            WHERE e.student_id = ?
            ORDER BY s.id ASC
        `).all(user.id)
        : [];

    res.json({success:true,user:{...user, enrolled_subjects: enrolledSubjects}});
});

// ==================================================
// SUBJECT & ENROLLMENT ROSTER ROUTES
// ==================================================

app.get("/api/subjects", authenticate, (req, res) => {
    const subjects = db.prepare(`
        SELECT
            s.id,
            s.code,
            s.name,
            s.description,
            s.created_at,
            (SELECT COUNT(*) FROM enrollments e JOIN users u ON u.id = e.student_id WHERE e.subject_id = s.id AND u.role = 'student') AS enrolled_students,
            (SELECT COUNT(DISTINCT a.date) FROM attendance a WHERE a.subject_id = s.id) AS sessions_count,
            (SELECT COUNT(*) FROM attendance a WHERE a.subject_id = s.id) AS total_records,
            (SELECT COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) FROM attendance a WHERE a.subject_id = s.id) AS present_count,
            (SELECT COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) FROM attendance a WHERE a.subject_id = s.id) AS absent_count
        FROM subjects s
        ORDER BY s.id ASC
    `).all().map(s => ({
        ...s,
        attendance_percentage: calcPercentage(s.present_count, s.total_records)
    }));

    res.json({ success: true, subjects });
});

app.post("/api/subjects", authenticate, adminOnly, (req, res) => {
    try {
        const code = String(req.body.code || "").trim().toUpperCase();
        const name = String(req.body.name || "").trim();
        const description = String(req.body.description || "").trim();
        const enrollAll = req.body.enroll_all === true;

        if (!/^[A-Z0-9_-]{2,16}$/.test(code) || name.length < 3) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid subject code (2-16 alphanumeric chars) and subject name"
            });
        }

        const createSubjectTx = db.transaction(() => {
            const result = db.prepare(`
                INSERT INTO subjects(code, name, description)
                VALUES(?, ?, ?)
            `).run(code, name, description);
            const subjectId = Number(result.lastInsertRowid);
            let enrolledCount = 0;

            if (enrollAll) {
                const students = db.prepare("SELECT id FROM users WHERE role='student'").all();
                const enrollStmt = db.prepare("INSERT OR IGNORE INTO enrollments(student_id, subject_id) VALUES(?, ?)");
                for (const st of students) {
                    enrollStmt.run(st.id, subjectId);
                    enrolledCount++;
                }
            }
            logAdminAction(req, "SUBJECT_CREATE", "subject", `Created subject ${code} (${name})`, enrolledCount);
            return subjectId;
        });

        const subjectId = createSubjectTx();
        const subject = db.prepare("SELECT * FROM subjects WHERE id=?").get(subjectId);
        res.status(201).json({ success: true, message: "Subject created", subject });
    } catch (error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({ success: false, message: "Subject code already exists" });
        }
        console.error("Create subject error:", error);
        res.status(500).json({ success: false, message: "Could not create subject" });
    }
});

app.get("/api/admin/subjects/:id/roster", authenticate, adminOnly, (req, res) => {
    const subjectId = Number(req.params.id);
    if (!Number.isInteger(subjectId) || subjectId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid subject ID" });
    }
    const subject = db.prepare("SELECT id, code, name, description FROM subjects WHERE id=?").get(subjectId);
    if (!subject) {
        return res.status(404).json({ success: false, message: "Subject not found" });
    }

    const search = String(req.query.search || "").trim().toLowerCase();
    let enrolled = db.prepare(`
        SELECT u.id, u.name, u.email, u.email_verified, e.enrolled_at
        FROM enrollments e
        JOIN users u ON u.id = e.student_id
        WHERE e.subject_id = ? AND u.role = 'student'
        ORDER BY u.id ASC
    `).all(subjectId);

    const available = db.prepare(`
        SELECT u.id, u.name, u.email, u.email_verified
        FROM users u
        WHERE u.role = 'student'
          AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = u.id AND e.subject_id = ?)
        ORDER BY u.id ASC
    `).all(subjectId);

    if (search) {
        enrolled = enrolled.filter(s =>
            s.name.toLowerCase().includes(search) ||
            s.email.toLowerCase().includes(search) ||
            String(s.id) === search
        );
    }

    res.json({ success: true, subject, enrolled, available });
});

app.post("/api/admin/subjects/:id/enroll", authenticate, adminOnly, (req, res) => {
    const subjectId = Number(req.params.id);
    const studentIds = Array.isArray(req.body.student_ids)
        ? req.body.student_ids.map(Number)
        : (req.body.student_id ? [Number(req.body.student_id)] : []);

    if (!Number.isInteger(subjectId) || subjectId <= 0 || studentIds.length === 0 || studentIds.some(id => !Number.isInteger(id) || id <= 0)) {
        return res.status(400).json({ success: false, message: "Provide a valid subject ID and student ID(s)" });
    }

    const subject = db.prepare("SELECT id, code, name FROM subjects WHERE id=?").get(subjectId);
    if (!subject) {
        return res.status(404).json({ success: false, message: "Subject not found" });
    }

    for (const sid of studentIds) {
        const student = db.prepare("SELECT id FROM users WHERE id=? AND role='student'").get(sid);
        if (!student) {
            return res.status(404).json({ success: false, message: `Student ${sid} not found` });
        }
    }

    try {
        const enrollTx = db.transaction(() => {
            const stmt = db.prepare("INSERT INTO enrollments(student_id, subject_id) VALUES(?, ?)");
            for (const sid of studentIds) {
                stmt.run(sid, subjectId);
            }
            logAdminAction(req, "ENROLLMENT_ADD", "enrollment", `Enrolled student ID(s) [${studentIds.join(", ")}] into ${subject.code}`, studentIds.length);
        });
        enrollTx();
        res.status(201).json({ success: true, message: `Enrolled ${studentIds.length} student(s) in ${subject.code}` });
    } catch (error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({ success: false, message: "Student is already enrolled in this subject" });
        }
        console.error("Enroll error:", error);
        res.status(500).json({ success: false, message: "Could not enroll student" });
    }
});

app.delete("/api/admin/subjects/:id/enrollments/:studentId", authenticate, adminOnly, (req, res) => {
    const subjectId = Number(req.params.id);
    const studentId = Number(req.params.studentId);
    if (!Number.isInteger(subjectId) || subjectId <= 0 || !Number.isInteger(studentId) || studentId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid subject or student ID" });
    }

    const subject = db.prepare("SELECT id, code FROM subjects WHERE id=?").get(subjectId);
    if (!subject) {
        return res.status(404).json({ success: false, message: "Subject not found" });
    }

    // Remove ONLY enrollment — historical attendance is preserved intentionally.
    const removeTx = db.transaction(() => {
        const resDel = db.prepare("DELETE FROM enrollments WHERE subject_id=? AND student_id=?").run(subjectId, studentId);
        if (resDel.changes > 0) {
            logAdminAction(req, "ENROLLMENT_REMOVE", "enrollment", `Removed student ${studentId} from ${subject.code} (historical attendance preserved)`, 1);
        }
        return resDel;
    });
    const result = removeTx();

    if (!result.changes) {
        return res.status(404).json({ success: false, message: "Enrollment record not found" });
    }
    res.json({ success: true, message: `Removed student ${studentId} from ${subject.code}` });
});

// ==================================================
// ADMIN & COMPATIBILITY STUDENT MANAGEMENT ROUTES
// ==================================================

function buildAdminStudentQuery(req) {
    const search = String(req.query.search || "").trim().toLowerCase();
    const subjectId = req.query.subject_id ? Number(req.query.subject_id) : null;
    const attendanceFilter = String(req.query.attendance_filter || "all");
    const page = Math.max(1, Number(req.query.page || 1));
    const limitParam = req.query.limit;
    const limit = limitParam === "all" ? 0 : Math.min(100, Math.max(1, Number(limitParam || 10)));

    let rows = db.prepare(`
        SELECT
            u.id,
            u.name,
            u.email,
            u.email_verified,
            (SELECT COUNT(*) FROM enrollments e WHERE e.student_id = u.id) AS enrolled_subjects_count,
            COUNT(a.id) AS total_classes,
            COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) AS present_count,
            COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
        FROM users u
        LEFT JOIN attendance a ON a.student_id = u.id ${Number.isInteger(subjectId) && subjectId > 0 ? "AND a.subject_id = @subjectId" : ""}
        WHERE u.role = 'student'
        ${Number.isInteger(subjectId) && subjectId > 0 ? "AND EXISTS (SELECT 1 FROM enrollments es WHERE es.student_id = u.id AND es.subject_id = @subjectId)" : ""}
        GROUP BY u.id
        ORDER BY u.id ASC
    `).all(Number.isInteger(subjectId) && subjectId > 0 ? { subjectId } : {});

    const enrStmt = db.prepare("SELECT subject_id FROM enrollments WHERE student_id=? ORDER BY subject_id ASC");
    rows = rows.map(r => {
        const pct = calcPercentage(r.present_count, r.total_classes);
        return {
            ...r,
            subject_ids: enrStmt.all(r.id).map(x => x.subject_id),
            attendance_percentage: pct,
            below_75: r.total_classes > 0 && pct < 75
        };
    });

    if (search) {
        rows = rows.filter(r =>
            r.name.toLowerCase().includes(search) ||
            r.email.toLowerCase().includes(search) ||
            String(r.id) === search
        );
    }

    if (attendanceFilter === "below_75") {
        rows = rows.filter(r => r.total_classes > 0 && r.attendance_percentage < 75);
    } else if (attendanceFilter === "above_75") {
        rows = rows.filter(r => r.total_classes === 0 || r.attendance_percentage >= 75);
    }

    const total = rows.length;
    const totalPages = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
    const safePage = Math.min(page, totalPages);
    const items = limit > 0 ? rows.slice((safePage - 1) * limit, safePage * limit) : rows;

    return {
        students: items,
        pagination: { page: safePage, limit: limit || total, total, totalPages }
    };
}

app.get("/api/admin/students", authenticate, adminOnly, (req, res) => {
    const data = buildAdminStudentQuery(req);
    res.json({ success: true, ...data });
});

app.get("/api/students", authenticate, adminOnly, (req, res) => {
    const students = db.prepare(`
        SELECT id,name,email,email_verified FROM users
        WHERE role='student' ORDER BY id DESC
    `).all();

    res.json({success:true,students});
});

async function handleAdminCreateStudent(req, res) {
    try {
        const name = String(req.body.name || "").trim();
        const email = String(req.body.email || "").trim().toLowerCase();
        const rawPassword = req.body.password !== undefined ? String(req.body.password) : "";
        const sendVerification = req.body.send_verification === true ||
            (req.body.send_verification !== false && req.path === "/api/students");

        // Admin can omit password to use default student password, or provide custom password (8+ chars).
        // Compatibility /api/students route keeps requiring explicit 8+ char password if provided empty unless using /api/admin/students.
        if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({success:false,message:"Enter a valid student name and email"});
        }
        let passwordToUse = rawPassword;
        if (!passwordToUse) {
            if (req.path === "/api/students") {
                return res.status(400).json({success:false,message:"Enter a name, valid email and password of at least 8 characters"});
            }
            passwordToUse = DEFAULT_STUDENT_PASSWORD;
        } else if (passwordToUse.length < 8) {
            return res.status(400).json({success:false,message:"Password must be at least 8 characters"});
        }

        const subjectIds = Array.isArray(req.body.subject_ids)
            ? req.body.subject_ids.map(Number).filter(n => Number.isInteger(n) && n > 0)
            : null;
        const initialVerified = sendVerification ? 0 : 1;

        let id;
        const createTx = db.transaction(() => {
            const result = db.prepare(`
                INSERT INTO users(name,email,password,role,email_verified)
                VALUES(?,?,?,'student',?)
            `).run(name,email,bcrypt.hashSync(passwordToUse,12),initialVerified);
            id = Number(result.lastInsertRowid);
            enrollStudentInSubjects(id, subjectIds);
            logAdminAction(req, "STUDENT_CREATE", "student", `Created student ${id} (${email})`, 1);
        });
        createTx();

        if (sendVerification) {
            try {
                const token = makeVerificationToken(id);
                await sendVerificationEmail({id,name,email},token);
            } catch(mailError) {
                db.prepare("DELETE FROM email_verification_tokens WHERE user_id=?").run(id);
                db.prepare("DELETE FROM enrollments WHERE student_id=?").run(id);
                db.prepare("DELETE FROM users WHERE id=?").run(id);
                console.error("Student invitation email failed:",mailError.message);
                return res.status(503).json({success:false,message:"Student was not created because the verification email could not be sent."});
            }
            return res.status(201).json({success:true,message:"Student created. A verification email was sent.",studentId:id});
        }

        res.status(201).json({success:true,message:"Student created and enrolled in selected subjects.",studentId:id});
    } catch(error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({success:false,message:"Email already registered"});
        }
        console.error("Admin student creation error:",error);
        res.status(500).json({success:false,message:"Could not create student"});
    }
}

app.post("/api/admin/students", authenticate, adminOnly, handleAdminCreateStudent);
app.post("/api/students", authenticate, adminOnly, handleAdminCreateStudent);

app.put("/api/admin/students/:id", authenticate, adminOnly, (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: "Invalid student ID" });
        }

        const existing = db.prepare("SELECT id, name, email, email_verified FROM users WHERE id=? AND role='student'").get(id);
        if (!existing) {
            return res.status(404).json({ success: false, message: "Student not found" });
        }

        const name = req.body.name !== undefined ? String(req.body.name).trim() : existing.name;
        const email = req.body.email !== undefined ? String(req.body.email).trim().toLowerCase() : existing.email;
        const emailVerified = req.body.email_verified !== undefined ? (req.body.email_verified ? 1 : 0) : existing.email_verified;
        const newPassword = req.body.password !== undefined ? String(req.body.password) : "";

        if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ success: false, message: "Enter a valid student name and email" });
        }
        if (newPassword && newPassword.length < 8) {
            return res.status(400).json({ success: false, message: "Password must be at least 8 characters" });
        }

        const updateTx = db.transaction(() => {
            if (newPassword) {
                db.prepare("UPDATE users SET name=?, email=?, email_verified=?, password=? WHERE id=? AND role='student'")
                    .run(name, email, emailVerified, bcrypt.hashSync(newPassword, 12), id);
            } else {
                db.prepare("UPDATE users SET name=?, email=?, email_verified=? WHERE id=? AND role='student'")
                    .run(name, email, emailVerified, id);
            }
            if (Array.isArray(req.body.subject_ids)) {
                const validIds = req.body.subject_ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
                db.prepare("DELETE FROM enrollments WHERE student_id=?").run(id);
                if (validIds.length > 0) {
                    const stmt = db.prepare("INSERT OR IGNORE INTO enrollments(student_id, subject_id) VALUES(?, ?)");
                    for (const sid of validIds) stmt.run(id, sid);
                }
            }
            logAdminAction(req, "STUDENT_UPDATE", "student", `Updated student ${id} (${email})`, 1);
        });

        updateTx();
        const updated = db.prepare("SELECT id, name, email, email_verified FROM users WHERE id=?").get(id);
        res.json({ success: true, message: "Student updated", student: updated });
    } catch (error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({ success: false, message: "Email already registered" });
        }
        console.error("Update student error:", error);
        res.status(500).json({ success: false, message: "Could not update student" });
    }
});

function handleDeleteStudent(req, res) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({success:false,message:"Invalid student ID"});
    }

    const remove = db.transaction(() => {
        db.prepare("DELETE FROM attendance WHERE student_id=?").run(id);
        db.prepare("DELETE FROM enrollments WHERE student_id=?").run(id);
        db.prepare("DELETE FROM email_verification_tokens WHERE user_id=?").run(id);
        const delRes = db.prepare(
            "DELETE FROM users WHERE id=? AND role='student'"
        ).run(id);
        if (delRes.changes > 0) {
            logAdminAction(req, "STUDENT_DELETE", "student", `Deleted student ${id}`, 1);
        }
        return delRes;
    });

    const result = remove();

    if (!result.changes) {
        return res.status(404).json({success:false,message:"Student not found"});
    }

    res.json({success:true,message:"Student deleted"});
}

app.delete("/api/admin/students/:id", authenticate, adminOnly, handleDeleteStudent);
app.delete("/api/students/:id", authenticate, adminOnly, handleDeleteStudent);

// ==================================================
// ADMIN ATTENDANCE MARKING, RECTIFICATION, RESET & REPORTS
// ==================================================

app.get("/api/admin/attendance", authenticate, adminOnly, (req, res) => {
    const mode = String(req.query.mode || "");
    const subjectId = req.query.subject_id ? Number(req.query.subject_id) : null;
    const date = String(req.query.date || "").trim();

    if (mode === "roster" || (Number.isInteger(subjectId) && subjectId > 0 && date)) {
        if (!Number.isInteger(subjectId) || subjectId <= 0 || !isValidIsoDate(date)) {
            return res.status(400).json({ success: false, message: "Provide a valid subject_id and YYYY-MM-DD date" });
        }
        const subject = db.prepare("SELECT id, code, name FROM subjects WHERE id=?").get(subjectId);
        if (!subject) {
            return res.status(404).json({ success: false, message: "Subject not found" });
        }

        const roster = db.prepare(`
            SELECT
                u.id AS student_id,
                u.name AS student_name,
                u.email AS student_email,
                a.status AS status,
                a.updated_at AS updated_at
            FROM enrollments e
            JOIN users u ON u.id = e.student_id
            LEFT JOIN attendance a ON a.student_id = u.id AND a.subject_id = e.subject_id AND a.date = ?
            WHERE e.subject_id = ? AND u.role = 'student'
            ORDER BY u.id ASC
        `).all(date, subjectId);

        const existingCount = roster.filter(r => r.status === "Present" || r.status === "Absent").length;
        const presentCount = roster.filter(r => r.status === "Present").length;
        const absentCount = roster.filter(r => r.status === "Absent").length;

        return res.json({
            success: true,
            subject,
            date,
            session_exists: existingCount > 0,
            existing_count: existingCount,
            total_students: roster.length,
            present_count: presentCount,
            absent_count: absentCount,
            attendance_percentage: calcPercentage(presentCount, existingCount),
            roster
        });
    }

    const studentId = req.query.student_id ? Number(req.query.student_id) : null;
    const startDate = String(req.query.start_date || "").trim();
    const endDate = String(req.query.end_date || "").trim();
    const statusFilter = String(req.query.status || "").trim();
    const search = String(req.query.search || "").trim().toLowerCase();
    const page = Math.max(1, Number(req.query.page || 1));
    const limitParam = req.query.limit;
    const limit = limitParam === "all" || !limitParam ? 0 : Math.min(200, Math.max(1, Number(limitParam)));

    const conditions = ["u.role = 'student'"];
    const params = [];

    if (Number.isInteger(subjectId) && subjectId > 0) {
        conditions.push("a.subject_id = ?");
        params.push(subjectId);
    }
    if (Number.isInteger(studentId) && studentId > 0) {
        conditions.push("a.student_id = ?");
        params.push(studentId);
    }
    if (isValidIsoDate(startDate)) {
        conditions.push("a.date >= ?");
        params.push(startDate);
    }
    if (isValidIsoDate(endDate)) {
        conditions.push("a.date <= ?");
        params.push(endDate);
    }
    if (statusFilter === "Present" || statusFilter === "Absent") {
        conditions.push("a.status = ?");
        params.push(statusFilter);
    }

    let records = db.prepare(`
        SELECT
            a.id,
            a.student_id,
            u.name AS student_name,
            u.email AS student_email,
            a.subject_id,
            COALESCE(s.code, UPPER(a.subject)) AS subject_code,
            COALESCE(s.name, a.subject) AS subject_name,
            a.date,
            COALESCE(a.start_time, '') AS start_time,
            COALESCE(a.end_time, '') AS end_time,
            a.status,
            a.created_at,
            a.updated_at
        FROM attendance a
        JOIN users u ON u.id = a.student_id
        LEFT JOIN subjects s ON s.id = a.subject_id
        WHERE ${conditions.join(" AND ")}
        ORDER BY a.date DESC, COALESCE(a.start_time, '') ASC, a.id DESC
    `).all(...params);

    if (search) {
        records = records.filter(r =>
            r.student_name.toLowerCase().includes(search) ||
            r.student_email.toLowerCase().includes(search) ||
            String(r.student_id) === search ||
            r.subject_name.toLowerCase().includes(search) ||
            r.subject_code.toLowerCase().includes(search)
        );
    }

    const total = records.length;
    const presentTotal = records.filter(r => r.status === "Present").length;
    const items = limit > 0 ? records.slice((page - 1) * limit, page * limit) : records;
    const totalPages = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;

    res.json({
        success: true,
        records: items,
        summary: {
            total,
            present_count: presentTotal,
            absent_count: total - presentTotal,
            attendance_percentage: calcPercentage(presentTotal, total)
        },
        pagination: { page: Math.min(page, totalPages), limit: limit || total, total, totalPages }
    });
});

app.post("/api/admin/attendance/bulk", authenticate, adminOnly, (req, res) => {
    const subjectId = Number(req.body.subject_id);
    const date = String(req.body.date || "").trim();
    const startTime = String(req.body.start_time || "").trim().slice(0, 10);
    const endTime = String(req.body.end_time || "").trim().slice(0, 10);
    const records = req.body.records;
    const confirmUpdate = req.body.confirm_update === true;

    if (!Number.isInteger(subjectId) || subjectId <= 0 || !isValidIsoDate(date) || !Array.isArray(records) || records.length === 0) {
        return res.status(400).json({ success: false, message: "Provide subject_id, valid YYYY-MM-DD date, and non-empty attendance records" });
    }

    const subject = db.prepare("SELECT id, code, name FROM subjects WHERE id=?").get(subjectId);
    if (!subject) {
        return res.status(404).json({ success: false, message: "Subject not found" });
    }

    const seenStudents = new Set();
    const normalized = [];
    for (const item of records) {
        const sid = Number(item.student_id);
        const status = item.status;
        if (!Number.isInteger(sid) || sid <= 0 || !["Present", "Absent"].includes(status)) {
            return res.status(400).json({ success: false, message: "Each attendance entry must include a valid student_id and Present/Absent status" });
        }
        if (seenStudents.has(sid)) {
            return res.status(400).json({ success: false, message: `Duplicate student_id ${sid} in bulk submission` });
        }
        seenStudents.add(sid);
        normalized.push({ student_id: sid, status });
    }

    const enrolledIds = new Set(
        db.prepare(`
            SELECT e.student_id
            FROM enrollments e
            JOIN users u ON u.id = e.student_id
            WHERE e.subject_id = ? AND u.role = 'student'
        `).all(subjectId).map(r => r.student_id)
    );
    for (const item of normalized) {
        if (!enrolledIds.has(item.student_id)) {
            return res.status(400).json({ success: false, message: `Student ID ${item.student_id} is not enrolled in ${subject.code}` });
        }
    }

    const existingCount = db.prepare(
        "SELECT COUNT(*) AS count FROM attendance WHERE subject_id = ? AND date = ?"
    ).get(subjectId, date).count;

    if (existingCount > 0 && !confirmUpdate) {
        return res.status(409).json({
            success: false,
            requiresConfirmation: true,
            existingCount,
            message: `Attendance is already saved for ${subject.code} on ${date}. Confirm to update existing records.`
        });
    }

    const presentCount = normalized.filter(r => r.status === "Present").length;
    const absentCount = normalized.filter(r => r.status === "Absent").length;

    const saveBulkTx = db.transaction(() => {
        const upsertStmt = db.prepare(`
            INSERT INTO attendance(student_id, subject_id, subject, date, start_time, end_time, status, created_at, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT(student_id, subject_id, date) WHERE subject_id IS NOT NULL
            DO UPDATE SET status = excluded.status, subject = excluded.subject,
                start_time = CASE WHEN excluded.start_time != '' THEN excluded.start_time ELSE attendance.start_time END,
                end_time = CASE WHEN excluded.end_time != '' THEN excluded.end_time ELSE attendance.end_time END,
                updated_at = CURRENT_TIMESTAMP
        `);
        for (const item of normalized) {
            upsertStmt.run(item.student_id, subjectId, subject.name, date, startTime, endTime, item.status);
        }
        logAdminAction(
            req,
            existingCount > 0 ? "ATTENDANCE_RECTIFY" : "ATTENDANCE_MARK",
            "attendance",
            `${existingCount > 0 ? "Corrected" : "Marked"} ${subject.code} attendance for ${date} (${presentCount} Present, ${absentCount} Absent)`,
            normalized.length
        );
    });

    saveBulkTx();

    res.status(existingCount > 0 ? 200 : 201).json({
        success: true,
        updated: existingCount > 0,
        message: existingCount > 0
            ? `Updated attendance for ${subject.code} (${date}).`
            : `Saved attendance for ${subject.code} (${date}).`,
        summary: {
            subject_id: subjectId,
            subject_code: subject.code,
            date,
            total_students: normalized.length,
            present_count: presentCount,
            absent_count: absentCount,
            attendance_percentage: calcPercentage(presentCount, normalized.length)
        }
    });
});

function buildResetScopeQuery(input) {
    const scope = String(input.scope || "").trim();
    const subjectId = input.subject_id ? Number(input.subject_id) : null;
    const date = String(input.date || "").trim();
    const startDate = String(input.start_date || "").trim();
    const endDate = String(input.end_date || "").trim();

    if (scope === "subject_date") {
        if (!Number.isInteger(subjectId) || subjectId <= 0 || !isValidIsoDate(date)) {
            return { error: "Select a valid subject and YYYY-MM-DD date" };
        }
        const subj = db.prepare("SELECT id, code, name FROM subjects WHERE id=?").get(subjectId);
        if (!subj) return { error: "Subject not found", status: 404 };
        return {
            where: "subject_id = ? AND date = ?",
            params: [subjectId, date],
            description: `${subj.code} on ${date}`
        };
    }

    if (scope === "all_subjects_date") {
        if (!isValidIsoDate(date)) {
            return { error: "Select a valid YYYY-MM-DD date" };
        }
        return {
            where: "date = ?",
            params: [date],
            description: `All subjects on ${date}`
        };
    }

    if (scope === "subject_range") {
        if (!Number.isInteger(subjectId) || subjectId <= 0 || !isValidIsoDate(startDate) || !isValidIsoDate(endDate) || startDate > endDate) {
            return { error: "Select a valid subject and date range (start_date <= end_date)" };
        }
        const subj = db.prepare("SELECT id, code, name FROM subjects WHERE id=?").get(subjectId);
        if (!subj) return { error: "Subject not found", status: 404 };
        return {
            where: "subject_id = ? AND date >= ? AND date <= ?",
            params: [subjectId, startDate, endDate],
            description: `${subj.code} from ${startDate} to ${endDate}`
        };
    }

    if (scope === "all_subjects_range") {
        if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || startDate > endDate) {
            return { error: "Select a valid date range (start_date <= end_date)" };
        }
        return {
            where: "date >= ? AND date <= ?",
            params: [startDate, endDate],
            description: `All subjects from ${startDate} to ${endDate}`
        };
    }

    return { error: "Invalid reset scope. Use subject_date, all_subjects_date, subject_range, or all_subjects_range" };
}

app.get("/api/admin/attendance/reset/preview", authenticate, adminOnly, (req, res) => {
    const spec = buildResetScopeQuery(req.query);
    if (spec.error) {
        return res.status(spec.status || 400).json({ success: false, message: spec.error });
    }
    const count = db.prepare(`SELECT COUNT(*) AS count FROM attendance WHERE ${spec.where}`).get(...spec.params).count;
    res.json({
        success: true,
        affected_count: count,
        description: spec.description
    });
});

app.post("/api/admin/attendance/reset", authenticate, adminOnly, (req, res) => {
    if (req.body.confirm_reset !== true) {
        return res.status(400).json({ success: false, message: "Explicit confirmation (confirm_reset: true) is required to reset attendance" });
    }
    const spec = buildResetScopeQuery(req.body);
    if (spec.error) {
        return res.status(spec.status || 400).json({ success: false, message: spec.error });
    }

    const resetTx = db.transaction(() => {
        const delRes = db.prepare(`DELETE FROM attendance WHERE ${spec.where}`).run(...spec.params);
        logAdminAction(
            req,
            "ATTENDANCE_RESET",
            "attendance",
            `Reset attendance for ${spec.description}`,
            delRes.changes
        );
        return delRes.changes;
    });

    const deletedCount = resetTx();
    res.json({
        success: true,
        deleted_count: deletedCount,
        description: spec.description,
        message: `Reset complete: removed ${deletedCount} attendance record(s) for ${spec.description}.`
    });
});

app.get("/api/admin/attendance/summary", authenticate, adminOnly, (req, res) => {
    const subjectId = req.query.subject_id ? Number(req.query.subject_id) : null;
    const startDate = String(req.query.start_date || "").trim();
    const endDate = String(req.query.end_date || "").trim();

    const attFilters = [];
    const attParams = [];
    if (Number.isInteger(subjectId) && subjectId > 0) {
        attFilters.push("a.subject_id = ?");
        attParams.push(subjectId);
    }
    if (isValidIsoDate(startDate)) {
        attFilters.push("a.date >= ?");
        attParams.push(startDate);
    }
    if (isValidIsoDate(endDate)) {
        attFilters.push("a.date <= ?");
        attParams.push(endDate);
    }
    const attWhere = attFilters.length ? `WHERE ${attFilters.join(" AND ")}` : "";

    const totalStudents = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='student'").get().count;
    const totalSubjects = db.prepare("SELECT COUNT(*) AS count FROM subjects").get().count;
    const totalEnrollments = db.prepare("SELECT COUNT(*) AS count FROM enrollments e JOIN users u ON u.id = e.student_id WHERE u.role='student'").get().count;

    const todayStr = new Date().toISOString().slice(0, 10);
    const todayAgg = db.prepare(`
        SELECT
            COUNT(*) AS total_records,
            COALESCE(SUM(CASE WHEN status='Present' THEN 1 ELSE 0 END), 0) AS present_records,
            COUNT(DISTINCT COALESCE(CAST(subject_id AS TEXT), subject)) AS subjects_marked
        FROM attendance
        WHERE date = ?
    `).get(todayStr);

    const agg = db.prepare(`
        SELECT
            COUNT(*) AS total_records,
            COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) AS present_records,
            COUNT(DISTINCT COALESCE(CAST(a.subject_id AS TEXT), a.subject) || ':' || a.date) AS total_sessions
        FROM attendance a
        ${attWhere}
    `).get(...attParams);

    const subjectStats = db.prepare(`
        SELECT
            s.id,
            s.code,
            s.name,
            (SELECT COUNT(*) FROM enrollments e JOIN users u ON u.id = e.student_id WHERE e.subject_id = s.id AND u.role = 'student') AS enrolled_students,
            COUNT(DISTINCT a.date) AS sessions_count,
            COUNT(a.id) AS total_records,
            COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) AS present_count,
            COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
        FROM subjects s
        LEFT JOIN attendance a ON a.subject_id = s.id
            ${isValidIsoDate(startDate) ? "AND a.date >= ?" : ""}
            ${isValidIsoDate(endDate) ? "AND a.date <= ?" : ""}
        ${Number.isInteger(subjectId) && subjectId > 0 ? "WHERE s.id = ?" : ""}
        GROUP BY s.id
        ORDER BY s.id ASC
    `).all(
        ...[
            ...(isValidIsoDate(startDate) ? [startDate] : []),
            ...(isValidIsoDate(endDate) ? [endDate] : []),
            ...(Number.isInteger(subjectId) && subjectId > 0 ? [subjectId] : [])
        ]
    ).map(s => ({
        ...s,
        attendance_percentage: calcPercentage(s.present_count, s.total_records)
    }));

    const studentStats = db.prepare(`
        SELECT
            u.id,
            u.name,
            u.email,
            COUNT(a.id) AS total_classes,
            COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) AS present_count,
            COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
        FROM users u
        LEFT JOIN attendance a ON a.student_id = u.id
            ${Number.isInteger(subjectId) && subjectId > 0 ? "AND a.subject_id = ?" : ""}
            ${isValidIsoDate(startDate) ? "AND a.date >= ?" : ""}
            ${isValidIsoDate(endDate) ? "AND a.date <= ?" : ""}
        WHERE u.role = 'student'
        GROUP BY u.id
        ORDER BY u.id ASC
    `).all(
        ...[
            ...(Number.isInteger(subjectId) && subjectId > 0 ? [subjectId] : []),
            ...(isValidIsoDate(startDate) ? [startDate] : []),
            ...(isValidIsoDate(endDate) ? [endDate] : [])
        ]
    ).map(st => {
        const pct = calcPercentage(st.present_count, st.total_classes);
        return {
            ...st,
            attendance_percentage: pct,
            below_75: st.total_classes > 0 && pct < 75
        };
    });

    const trends = db.prepare(`
        SELECT
            a.date,
            COALESCE(s.code, UPPER(a.subject)) AS subject_code,
            COALESCE(s.name, a.subject) AS subject_name,
            COUNT(a.id) AS total_count,
            COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) AS present_count,
            COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
        FROM attendance a
        LEFT JOIN subjects s ON s.id = a.subject_id
        ${attWhere}
        GROUP BY a.date, COALESCE(s.code, a.subject)
        ORDER BY a.date DESC
        LIMIT 10
    `).all(...attParams).reverse().map(t => ({
        ...t,
        attendance_percentage: calcPercentage(t.present_count, t.total_count)
    }));

    const lowAttendanceStudents = studentStats.filter(s => s.below_75);
    const recentAudit = db.prepare("SELECT id, admin_email, action, target_type, details, affected_count, created_at FROM audit_logs ORDER BY id DESC LIMIT 6").all();

    res.json({
        success: true,
        overview: {
            total_students: totalStudents,
            total_subjects: totalSubjects,
            total_enrollments: totalEnrollments,
            total_sessions: agg.total_sessions,
            total_records: agg.total_records,
            present_records: agg.present_records,
            average_attendance_percentage: calcPercentage(agg.present_records, agg.total_records),
            low_attendance_count: lowAttendanceStudents.length,
            today_date: todayStr,
            today_records: todayAgg.total_records,
            today_present: todayAgg.present_records,
            today_subjects_marked: todayAgg.subjects_marked,
            today_percentage: calcPercentage(todayAgg.present_records, todayAgg.total_records)
        },
        subjects: subjectStats,
        students: studentStats,
        low_attendance_students: lowAttendanceStudents,
        trends,
        recent_audit: recentAudit
    });
});

app.get("/api/admin/attendance/export", authenticate, adminOnly, (req, res) => {
    const subjectId = req.query.subject_id ? Number(req.query.subject_id) : null;
    const studentId = req.query.student_id ? Number(req.query.student_id) : null;
    const startDate = String(req.query.start_date || "").trim();
    const endDate = String(req.query.end_date || "").trim();

    const conditions = ["u.role = 'student'"];
    const params = [];
    if (Number.isInteger(subjectId) && subjectId > 0) {
        conditions.push("a.subject_id = ?");
        params.push(subjectId);
    }
    if (Number.isInteger(studentId) && studentId > 0) {
        conditions.push("a.student_id = ?");
        params.push(studentId);
    }
    if (isValidIsoDate(startDate)) {
        conditions.push("a.date >= ?");
        params.push(startDate);
    }
    if (isValidIsoDate(endDate)) {
        conditions.push("a.date <= ?");
        params.push(endDate);
    }

    const rows = db.prepare(`
        SELECT
            a.date,
            COALESCE(a.start_time, '') AS start_time,
            COALESCE(a.end_time, '') AS end_time,
            COALESCE(s.code, UPPER(a.subject)) AS subject_code,
            COALESCE(s.name, a.subject) AS subject_name,
            u.id AS student_id,
            u.name AS student_name,
            u.email AS student_email,
            a.status,
            a.updated_at
        FROM attendance a
        JOIN users u ON u.id = a.student_id
        LEFT JOIN subjects s ON s.id = a.subject_id
        WHERE ${conditions.join(" AND ")}
        ORDER BY a.date DESC, COALESCE(a.start_time, '') ASC, subject_code ASC, u.id ASC
    `).all(...params);

    const header = ["Date", "Start Time", "End Time", "Subject Code", "Subject Name", "Student ID", "Student Name", "Student Email", "Status", "Updated At"];
    const lines = [header.map(escapeCsvCell).join(",")];
    for (const r of rows) {
        lines.push([
            r.date, r.start_time, r.end_time, r.subject_code, r.subject_name, r.student_id, r.student_name, r.student_email, r.status, r.updated_at || ""
        ].map(escapeCsvCell).join(","));
    }

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="campusconnect-attendance-report.csv"');
    res.send(lines.join("\n"));
});

app.get("/api/admin/audit-logs", authenticate, adminOnly, (req, res) => {
    const actionFilter = String(req.query.action || "").trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));

    let rows = db.prepare(`
        SELECT id, admin_id, admin_email, action, target_type, details, affected_count, created_at
        FROM audit_logs
        ${actionFilter ? "WHERE action = ?" : ""}
        ORDER BY id DESC
    `).all(...(actionFilter ? [actionFilter] : []));

    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    res.json({
        success: true,
        logs: rows.slice((safePage - 1) * limit, safePage * limit),
        pagination: { page: safePage, limit, total, totalPages }
    });
});

// ==================================================
// STUDENT ATTENDANCE & SUMMARY ROUTES (STRICT SELF-SCOPE)
// ==================================================

app.get("/api/student/attendance", authenticate, (req, res) => {
    if (req.user.role === "student" && req.query.student_id && Number(req.query.student_id) !== req.user.id) {
        return res.status(403).json({ success: false, message: "Students can only access their own attendance records" });
    }

    const targetStudentId = req.user.id;
    const subjectId = req.query.subject_id ? Number(req.query.subject_id) : null;
    const startDate = String(req.query.start_date || "").trim();
    const endDate = String(req.query.end_date || "").trim();

    const conditions = ["a.student_id = ?"];
    const params = [targetStudentId];
    if (Number.isInteger(subjectId) && subjectId > 0) {
        conditions.push("a.subject_id = ?");
        params.push(subjectId);
    }
    if (isValidIsoDate(startDate)) {
        conditions.push("a.date >= ?");
        params.push(startDate);
    }
    if (isValidIsoDate(endDate)) {
        conditions.push("a.date <= ?");
        params.push(endDate);
    }

    const attendance = db.prepare(`
        SELECT
            a.id,
            a.student_id,
            a.subject_id,
            COALESCE(s.code, UPPER(a.subject)) AS subject_code,
            COALESCE(s.name, a.subject) AS subject_name,
            a.subject AS legacy_subject,
            a.date,
            COALESCE(a.start_time, '') AS start_time,
            COALESCE(a.end_time, '') AS end_time,
            a.status,
            a.created_at,
            a.updated_at
        FROM attendance a
        LEFT JOIN subjects s ON s.id = a.subject_id
        WHERE ${conditions.join(" AND ")}
        ORDER BY a.date DESC, COALESCE(a.start_time, '') ASC, a.id DESC
    `).all(...params);

    res.json({ success: true, attendance });
});

app.get("/api/student/attendance/summary", authenticate, (req, res) => {
    if (req.user.role === "student" && req.query.student_id && Number(req.query.student_id) !== req.user.id) {
        return res.status(403).json({ success: false, message: "Students can only access their own attendance summary" });
    }

    const student = db.prepare("SELECT id, name, email, role, email_verified FROM users WHERE id=?").get(req.user.id);
    if (!student) {
        return res.status(404).json({ success: false, message: "User not found" });
    }

    const overall = db.prepare(`
        SELECT
            COUNT(id) AS total_classes,
            COALESCE(SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END), 0) AS present_count,
            COALESCE(SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
        FROM attendance
        WHERE student_id = ?
    `).get(req.user.id);

    const subjectBreakdown = db.prepare(`
        SELECT
            s.id AS subject_id,
            s.code,
            s.name,
            COUNT(a.id) AS total_classes,
            COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) AS present_count,
            COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
        FROM enrollments e
        JOIN subjects s ON s.id = e.subject_id
        LEFT JOIN attendance a ON a.student_id = e.student_id AND a.subject_id = e.subject_id
        WHERE e.student_id = ?
        GROUP BY s.id
        ORDER BY s.id ASC
    `).all(req.user.id).map(s => {
        const pct = calcPercentage(s.present_count, s.total_classes);
        return {
            ...s,
            attendance_percentage: pct,
            below_75: s.total_classes > 0 && pct < 75
        };
    });

    const overallPct = calcPercentage(overall.present_count, overall.total_classes);
    res.json({
        success: true,
        profile: student,
        overview: {
            total_classes: overall.total_classes,
            present_count: overall.present_count,
            absent_count: overall.absent_count,
            attendance_percentage: overallPct,
            below_75: overall.total_classes > 0 && overallPct < 75
        },
        subjects: subjectBreakdown
    });
});

// Compatibility attendance routes preserved for existing clients/tests
app.post("/api/attendance",authenticate,adminOnly,(req,res) => {
    const {student_id,subject_id,subject,date,status} = req.body;
    const cleanDate = String(date || "").trim();
    const cleanSubject = String(subject || "").trim();
    const parsedSubjectId = subject_id ? Number(subject_id) : null;

    if (!Number.isInteger(student_id) || student_id <= 0 || !cleanDate ||
        !["Present","Absent"].includes(status)) {
        return res.status(400).json({success:false,message:"Invalid attendance data"});
    }

    let resolvedSubject = null;
    if (Number.isInteger(parsedSubjectId) && parsedSubjectId > 0) {
        resolvedSubject = db.prepare("SELECT id, code, name FROM subjects WHERE id=?").get(parsedSubjectId);
        if (!resolvedSubject) {
            return res.status(404).json({success:false,message:"Subject not found"});
        }
    } else if (cleanSubject) {
        resolvedSubject = db.prepare("SELECT id, code, name FROM subjects WHERE LOWER(code)=LOWER(?) OR LOWER(name)=LOWER(?)").get(cleanSubject, cleanSubject);
    } else {
        return res.status(400).json({success:false,message:"Invalid attendance data"});
    }

    const student = db.prepare(
        "SELECT id FROM users WHERE id=? AND role='student'"
    ).get(student_id);

    if (!student) {
        return res.status(404).json({success:false,message:"Student not found"});
    }

    if (resolvedSubject) {
        enrollStudentInSubjects(student_id, [resolvedSubject.id]);
        db.prepare(`
            INSERT INTO attendance(student_id, subject_id, subject, date, status, created_at, updated_at)
            VALUES(?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT(student_id, subject_id, date) WHERE subject_id IS NOT NULL
            DO UPDATE SET status = excluded.status, subject = excluded.subject, updated_at = CURRENT_TIMESTAMP
        `).run(student_id, resolvedSubject.id, resolvedSubject.name, cleanDate, status);
    } else {
        db.prepare(`
            INSERT INTO attendance(student_id, subject, date, status, created_at, updated_at)
            VALUES(?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `).run(student_id, cleanSubject, cleanDate, status);
    }

    res.status(201).json({success:true,message:"Attendance saved"});
});

app.get("/api/attendance",authenticate,(req,res) => {
    let studentId = req.user.id;

    if (req.user.role === "admin") {
        studentId = Number(req.query.student_id);

        if (!Number.isInteger(studentId) || studentId <= 0) {
            return res.status(400).json({success:false,message:"Provide student_id"});
        }
    }

    const attendance = db.prepare(`
        SELECT a.*, COALESCE(s.code, UPPER(a.subject)) AS subject_code, COALESCE(s.name, a.subject) AS subject_name
        FROM attendance a
        LEFT JOIN subjects s ON s.id = a.subject_id
        WHERE a.student_id=? ORDER BY a.date DESC, a.id DESC
    `).all(studentId);

    res.json({success:true,attendance});
});

// ==================================================
// PROFESSIONAL NOTICES MANAGEMENT ROUTES
// ==================================================

function attachNoticeSubjects(notices) {
    const stmt = db.prepare(`
        SELECT s.id, s.code, s.name
        FROM notice_subjects ns
        JOIN subjects s ON s.id = ns.subject_id
        WHERE ns.notice_id = ?
        ORDER BY s.id ASC
    `);
    return notices.map(n => ({
        ...n,
        subjects: stmt.all(n.id)
    }));
}

app.get("/api/notices", authenticate, (req, res) => {
    const search = String(req.query.search || "").trim().toLowerCase();
    const subjectId = req.query.subject_id ? Number(req.query.subject_id) : null;
    const priority = String(req.query.priority || "").trim().toLowerCase();
    const publishedParam = String(req.query.published || "").trim().toLowerCase();

    let rows;
    if (req.user.role === "admin") {
        rows = db.prepare(`
            SELECT * FROM notices
            ORDER BY COALESCE(publication_date, substr(created_at,1,10)) DESC, id DESC
        `).all();
    } else {
        const todayStr = new Date().toISOString().slice(0, 10);
        rows = db.prepare(`
            SELECT DISTINCT n.*
            FROM notices n
            WHERE n.is_published = 1
              AND (n.expiry_date IS NULL OR n.expiry_date = '' OR n.expiry_date >= ?)
              AND (
                    n.audience_type = 'all'
                    OR EXISTS (
                        SELECT 1
                        FROM notice_subjects ns
                        JOIN enrollments e ON e.subject_id = ns.subject_id
                        WHERE ns.notice_id = n.id AND e.student_id = ?
                    )
              )
            ORDER BY COALESCE(n.publication_date, substr(n.created_at,1,10)) DESC, n.id DESC
        `).all(todayStr, req.user.id);
    }

    rows = attachNoticeSubjects(rows);

    if (search) {
        rows = rows.filter(n =>
            n.title.toLowerCase().includes(search) ||
            n.content.toLowerCase().includes(search) ||
            (n.category || "").toLowerCase().includes(search)
        );
    }
    if (Number.isInteger(subjectId) && subjectId > 0) {
        rows = rows.filter(n => n.subjects.some(s => s.id === subjectId));
    }
    if (["normal", "important", "urgent"].includes(priority)) {
        rows = rows.filter(n => n.priority === priority);
    }
    if (req.user.role === "admin" && (publishedParam === "1" || publishedParam === "0")) {
        rows = rows.filter(n => String(n.is_published) === publishedParam);
    }

    res.json({ success: true, notices: rows });
});

function parseAudienceSubjects(body) {
    const audienceType = body.audience_type === "subjects" ? "subjects" : "all";
    const subjectIds = Array.isArray(body.subject_ids)
        ? [...new Set(body.subject_ids.map(Number).filter(n => Number.isInteger(n) && n > 0))]
        : [];
    return { audienceType, subjectIds };
}

app.post("/api/notices", authenticate, adminOnly, (req, res) => {
    const cleanTitle = String(req.body.title || "").trim();
    const cleanContent = String(req.body.content || "").trim();
    const pubDate = isValidIsoDate(req.body.publication_date) ? String(req.body.publication_date).trim() : new Date().toISOString().slice(0, 10);
    const expiryDate = req.body.expiry_date ? String(req.body.expiry_date).trim() : "";
    const priority = ["normal", "important", "urgent"].includes(req.body.priority) ? req.body.priority : "normal";
    const category = String(req.body.category || "General").trim() || "General";
    const isPublished = req.body.is_published === false || req.body.is_published === 0 ? 0 : 1;
    const { audienceType, subjectIds } = parseAudienceSubjects(req.body);

    if (!cleanTitle || !cleanContent) {
        return res.status(400).json({ success: false, message: "Enter title and content" });
    }
    if (expiryDate && !isValidIsoDate(expiryDate)) {
        return res.status(400).json({ success: false, message: "Expiry date must be YYYY-MM-DD" });
    }
    if (audienceType === "subjects" && subjectIds.length === 0) {
        return res.status(400).json({ success: false, message: "Select at least one target subject" });
    }

    const createNoticeTx = db.transaction(() => {
        const result = db.prepare(`
            INSERT INTO notices(title, content, publication_date, expiry_date, audience_type, category, priority, is_published, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).run(cleanTitle, cleanContent, pubDate, expiryDate || null, audienceType, category, priority, isPublished);
        const nid = Number(result.lastInsertRowid);
        if (audienceType === "subjects") {
            const ins = db.prepare("INSERT OR IGNORE INTO notice_subjects(notice_id, subject_id) VALUES(?, ?)");
            for (const sid of subjectIds) ins.run(nid, sid);
        }
        logAdminAction(req, "NOTICE_CREATE", "notice", `Created notice ${nid}: ${cleanTitle}`, 1);
        return nid;
    });

    const id = createNoticeTx();
    res.status(201).json({ success: true, message: "Notice published", id });
});

app.put("/api/notices/:id", authenticate, adminOnly, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid notice ID" });
    }
    const existing = db.prepare("SELECT * FROM notices WHERE id=?").get(id);
    if (!existing) {
        return res.status(404).json({ success: false, message: "Notice not found" });
    }

    const cleanTitle = req.body.title !== undefined ? String(req.body.title).trim() : existing.title;
    const cleanContent = req.body.content !== undefined ? String(req.body.content).trim() : existing.content;
    const pubDate = req.body.publication_date !== undefined ? String(req.body.publication_date).trim() : existing.publication_date;
    const expiryDate = req.body.expiry_date !== undefined ? String(req.body.expiry_date || "").trim() : (existing.expiry_date || "");
    const priority = req.body.priority !== undefined && ["normal", "important", "urgent"].includes(req.body.priority) ? req.body.priority : existing.priority;
    const category = req.body.category !== undefined ? String(req.body.category).trim() || "General" : existing.category;
    const isPublished = req.body.is_published !== undefined ? (req.body.is_published ? 1 : 0) : existing.is_published;
    const { audienceType, subjectIds } = req.body.audience_type !== undefined
        ? parseAudienceSubjects(req.body)
        : { audienceType: existing.audience_type, subjectIds: null };

    if (!cleanTitle || !cleanContent) {
        return res.status(400).json({ success: false, message: "Enter title and content" });
    }
    if (expiryDate && !isValidIsoDate(expiryDate)) {
        return res.status(400).json({ success: false, message: "Expiry date must be YYYY-MM-DD" });
    }
    if (audienceType === "subjects" && subjectIds !== null && subjectIds.length === 0) {
        return res.status(400).json({ success: false, message: "Select at least one target subject" });
    }

    const updateTx = db.transaction(() => {
        db.prepare(`
            UPDATE notices
            SET title=?, content=?, publication_date=?, expiry_date=?, audience_type=?, category=?, priority=?, is_published=?, updated_at=CURRENT_TIMESTAMP
            WHERE id=?
        `).run(cleanTitle, cleanContent, pubDate, expiryDate || null, audienceType, category, priority, isPublished, id);

        if (audienceType === "all") {
            db.prepare("DELETE FROM notice_subjects WHERE notice_id=?").run(id);
        } else if (subjectIds !== null) {
            db.prepare("DELETE FROM notice_subjects WHERE notice_id=?").run(id);
            const ins = db.prepare("INSERT OR IGNORE INTO notice_subjects(notice_id, subject_id) VALUES(?, ?)");
            for (const sid of subjectIds) ins.run(id, sid);
        }
        logAdminAction(req, "NOTICE_UPDATE", "notice", `Updated notice ${id}`, 1);
    });

    updateTx();
    res.json({ success: true, message: "Notice updated" });
});

app.patch("/api/notices/:id/publish", authenticate, adminOnly, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid notice ID" });
    }
    const isPublished = req.body.is_published ? 1 : 0;
    const result = db.prepare("UPDATE notices SET is_published=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(isPublished, id);
    if (!result.changes) {
        return res.status(404).json({ success: false, message: "Notice not found" });
    }
    logAdminAction(req, "NOTICE_PUBLISH", "notice", `${isPublished ? "Published" : "Unpublished"} notice ${id}`, 1);
    res.json({ success: true, message: isPublished ? "Notice published" : "Notice unpublished" });
});

app.delete("/api/notices/:id", authenticate, adminOnly, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid notice ID" });
    }

    const delTx = db.transaction(() => {
        const result = db.prepare("DELETE FROM notices WHERE id=?").run(id);
        if (result.changes > 0) {
            logAdminAction(req, "NOTICE_DELETE", "notice", `Deleted notice ${id}`, 1);
        }
        return result;
    });

    const result = delTx();
    if (!result.changes) {
        return res.status(404).json({ success: false, message: "Notice not found" });
    }

    res.json({ success: true, message: "Notice deleted" });
});

// ==================================================
// PROFESSIONAL EVENTS MANAGEMENT ROUTES
// ==================================================

const VALID_EVENT_CATEGORIES = ["Academic", "Workshop", "Seminar", "Competition", "Sports", "General"];

function attachEventSubjects(events) {
    const stmt = db.prepare(`
        SELECT s.id, s.code, s.name
        FROM event_subjects es
        JOIN subjects s ON s.id = es.subject_id
        WHERE es.event_id = ?
        ORDER BY s.id ASC
    `);
    return events.map(ev => ({
        ...ev,
        subjects: stmt.all(ev.id)
    }));
}

app.get("/api/events", authenticate, (req, res) => {
    const search = String(req.query.search || "").trim().toLowerCase();
    const category = String(req.query.category || "").trim();
    const subjectId = req.query.subject_id ? Number(req.query.subject_id) : null;
    const statusFilter = String(req.query.status || "all").trim().toLowerCase();
    const todayStr = new Date().toISOString().slice(0, 10);

    let rows;
    if (req.user.role === "admin") {
        rows = db.prepare("SELECT * FROM events ORDER BY event_date ASC, id ASC").all();
    } else {
        rows = db.prepare(`
            SELECT DISTINCT ev.*
            FROM events ev
            WHERE ev.is_published = 1
              AND (
                    ev.audience_type = 'all'
                    OR EXISTS (
                        SELECT 1
                        FROM event_subjects es
                        JOIN enrollments e ON e.subject_id = es.subject_id
                        WHERE es.event_id = ev.id AND e.student_id = ?
                    )
              )
            ORDER BY ev.event_date ASC, ev.id ASC
        `).all(req.user.id);
    }

    rows = attachEventSubjects(rows).map(ev => ({
        ...ev,
        is_completed: ev.event_date < todayStr
    }));

    if (search) {
        rows = rows.filter(ev =>
            ev.title.toLowerCase().includes(search) ||
            ev.description.toLowerCase().includes(search) ||
            (ev.venue || "").toLowerCase().includes(search)
        );
    }
    if (category && VALID_EVENT_CATEGORIES.includes(category)) {
        rows = rows.filter(ev => ev.category === category);
    }
    if (Number.isInteger(subjectId) && subjectId > 0) {
        rows = rows.filter(ev => ev.subjects.some(s => s.id === subjectId));
    }
    if (statusFilter === "upcoming") {
        rows = rows.filter(ev => !ev.is_completed);
    } else if (statusFilter === "completed") {
        rows = rows.filter(ev => ev.is_completed);
    }

    res.json({ success: true, events: rows });
});

app.post("/api/events", authenticate, adminOnly, (req, res) => {
    const cleanTitle = String(req.body.title || "").trim();
    const cleanDescription = String(req.body.description || "").trim();
    const cleanDate = String(req.body.event_date || "").trim();
    const startTime = String(req.body.start_time || "").trim();
    const endTime = String(req.body.end_time || "").trim();
    const venue = String(req.body.venue || "").trim();
    const category = VALID_EVENT_CATEGORIES.includes(req.body.category) ? req.body.category : "General";
    const isPublished = req.body.is_published === false || req.body.is_published === 0 ? 0 : 1;
    const { audienceType, subjectIds } = parseAudienceSubjects(req.body);

    if (!cleanTitle || !cleanDescription || !isValidIsoDate(cleanDate)) {
        return res.status(400).json({ success: false, message: "Complete event details with YYYY-MM-DD event_date" });
    }
    if (audienceType === "subjects" && subjectIds.length === 0) {
        return res.status(400).json({ success: false, message: "Select at least one target subject" });
    }

    const createEventTx = db.transaction(() => {
        const result = db.prepare(`
            INSERT INTO events(title, description, event_date, start_time, end_time, venue, category, audience_type, is_published, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).run(cleanTitle, cleanDescription, cleanDate, startTime, endTime, venue, category, audienceType, isPublished);
        const eid = Number(result.lastInsertRowid);
        if (audienceType === "subjects") {
            const ins = db.prepare("INSERT OR IGNORE INTO event_subjects(event_id, subject_id) VALUES(?, ?)");
            for (const sid of subjectIds) ins.run(eid, sid);
        }
        logAdminAction(req, "EVENT_CREATE", "event", `Created event ${eid}: ${cleanTitle}`, 1);
        return eid;
    });

    const id = createEventTx();
    res.status(201).json({ success: true, message: "Event created", id });
});

app.put("/api/events/:id", authenticate, adminOnly, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid event ID" });
    }
    const existing = db.prepare("SELECT * FROM events WHERE id=?").get(id);
    if (!existing) {
        return res.status(404).json({ success: false, message: "Event not found" });
    }

    const cleanTitle = req.body.title !== undefined ? String(req.body.title).trim() : existing.title;
    const cleanDescription = req.body.description !== undefined ? String(req.body.description).trim() : existing.description;
    const cleanDate = req.body.event_date !== undefined ? String(req.body.event_date).trim() : existing.event_date;
    const startTime = req.body.start_time !== undefined ? String(req.body.start_time).trim() : (existing.start_time || "");
    const endTime = req.body.end_time !== undefined ? String(req.body.end_time).trim() : (existing.end_time || "");
    const venue = req.body.venue !== undefined ? String(req.body.venue).trim() : (existing.venue || "");
    const category = req.body.category !== undefined && VALID_EVENT_CATEGORIES.includes(req.body.category) ? req.body.category : existing.category;
    const isPublished = req.body.is_published !== undefined ? (req.body.is_published ? 1 : 0) : existing.is_published;
    const { audienceType, subjectIds } = req.body.audience_type !== undefined
        ? parseAudienceSubjects(req.body)
        : { audienceType: existing.audience_type, subjectIds: null };

    if (!cleanTitle || !cleanDescription || !isValidIsoDate(cleanDate)) {
        return res.status(400).json({ success: false, message: "Complete event details with YYYY-MM-DD event_date" });
    }
    if (audienceType === "subjects" && subjectIds !== null && subjectIds.length === 0) {
        return res.status(400).json({ success: false, message: "Select at least one target subject" });
    }

    const updateTx = db.transaction(() => {
        db.prepare(`
            UPDATE events
            SET title=?, description=?, event_date=?, start_time=?, end_time=?, venue=?, category=?, audience_type=?, is_published=?, updated_at=CURRENT_TIMESTAMP
            WHERE id=?
        `).run(cleanTitle, cleanDescription, cleanDate, startTime, endTime, venue, category, audienceType, isPublished, id);

        if (audienceType === "all") {
            db.prepare("DELETE FROM event_subjects WHERE event_id=?").run(id);
        } else if (subjectIds !== null) {
            db.prepare("DELETE FROM event_subjects WHERE event_id=?").run(id);
            const ins = db.prepare("INSERT OR IGNORE INTO event_subjects(event_id, subject_id) VALUES(?, ?)");
            for (const sid of subjectIds) ins.run(id, sid);
        }
        logAdminAction(req, "EVENT_UPDATE", "event", `Updated event ${id}`, 1);
    });

    updateTx();
    res.json({ success: true, message: "Event updated" });
});

app.patch("/api/events/:id/publish", authenticate, adminOnly, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid event ID" });
    }
    const isPublished = req.body.is_published ? 1 : 0;
    const result = db.prepare("UPDATE events SET is_published=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(isPublished, id);
    if (!result.changes) {
        return res.status(404).json({ success: false, message: "Event not found" });
    }
    logAdminAction(req, "EVENT_PUBLISH", "event", `${isPublished ? "Published" : "Unpublished"} event ${id}`, 1);
    res.json({ success: true, message: isPublished ? "Event published" : "Event unpublished" });
});

app.delete("/api/events/:id", authenticate, adminOnly, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid event ID" });
    }

    const delTx = db.transaction(() => {
        const result = db.prepare("DELETE FROM events WHERE id=?").run(id);
        if (result.changes > 0) {
            logAdminAction(req, "EVENT_DELETE", "event", `Deleted event ${id}`, 1);
        }
        return result;
    });

    const result = delTx();
    if (!result.changes) {
        return res.status(404).json({ success: false, message: "Event not found" });
    }

    res.json({ success: true, message: "Event deleted" });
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
