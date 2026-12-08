#!/usr/bin/env node
"use strict";

/**
 * Safe, repeatable sample attendance seed script for local development databases.
 *
 * Usage:
 *   node scripts/seed-sample-attendance.js --reset
 *
 * Options:
 *   --reset                 Clear previous attendance records before seeding the 5-day schedule.
 *   --clean-notices-events  Remove legacy "Demo" labels from notices/events without deleting items.
 *   --db <path>             Override target SQLite database path (defaults to DB_PATH or database/campusconnect.db).
 *
 * Safety:
 *   - Preserves all users, admin credentials, student passwords, subjects, enrollments, notices, and events.
 *   - Refuses to run when NODE_ENV=production unless --force-production is explicitly supplied.
 */

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const Database = require("better-sqlite3");

const FIVE_DAY_TIMETABLE = [
    // Day 1: Monday 2026-11-30
    { day: "Monday", date: "2026-11-30", subjectCode: "DSA", startTime: "09:00", endTime: "10:00", targetRatio: 0.77 },
    { day: "Monday", date: "2026-11-30", subjectCode: "DBMS", startTime: "10:15", endTime: "11:15", targetRatio: 0.73 },
    { day: "Monday", date: "2026-11-30", subjectCode: "CN", startTime: "11:30", endTime: "12:30", targetRatio: 0.77 },
    { day: "Monday", date: "2026-11-30", subjectCode: "SE", startTime: "14:00", endTime: "15:00", targetRatio: 0.77 },

    // Day 2: Tuesday 2026-12-01
    { day: "Tuesday", date: "2026-12-01", subjectCode: "DSA", startTime: "09:00", endTime: "10:00", targetRatio: 0.73 },
    { day: "Tuesday", date: "2026-12-01", subjectCode: "OS", startTime: "10:15", endTime: "11:15", targetRatio: 0.77 },
    { day: "Tuesday", date: "2026-12-01", subjectCode: "CN", startTime: "13:30", endTime: "14:30", targetRatio: 0.70 },

    // Day 3: Wednesday 2026-12-02
    { day: "Wednesday", date: "2026-12-02", subjectCode: "DBMS", startTime: "09:30", endTime: "10:30", targetRatio: 0.77 },
    { day: "Wednesday", date: "2026-12-02", subjectCode: "OS", startTime: "11:00", endTime: "12:00", targetRatio: 0.73 },
    { day: "Wednesday", date: "2026-12-02", subjectCode: "CN", startTime: "14:00", endTime: "15:00", targetRatio: 0.77 },
    { day: "Wednesday", date: "2026-12-02", subjectCode: "SE", startTime: "15:15", endTime: "16:15", targetRatio: 0.73 },

    // Day 4: Thursday 2026-12-03
    { day: "Thursday", date: "2026-12-03", subjectCode: "DSA", startTime: "10:00", endTime: "11:00", targetRatio: 0.80 },
    { day: "Thursday", date: "2026-12-03", subjectCode: "DBMS", startTime: "11:15", endTime: "12:15", targetRatio: 0.70 },
    { day: "Thursday", date: "2026-12-03", subjectCode: "CN", startTime: "14:30", endTime: "15:30", targetRatio: 0.73 },

    // Day 5: Friday 2026-12-04
    { day: "Friday", date: "2026-12-04", subjectCode: "DSA", startTime: "09:00", endTime: "10:00", targetRatio: 0.77 },
    { day: "Friday", date: "2026-12-04", subjectCode: "DBMS", startTime: "10:15", endTime: "11:15", targetRatio: 0.77 },
    { day: "Friday", date: "2026-12-04", subjectCode: "OS", startTime: "13:30", endTime: "14:30", targetRatio: 0.77 },
    { day: "Friday", date: "2026-12-04", subjectCode: "SE", startTime: "14:45", endTime: "15:45", targetRatio: 0.80 }
];

function deterministicScore(studentId, subjectCode, date) {
    // Give each student a deterministic baseline regularity plus per-session variation so students do not look uniform.
    const baseline = ((studentId * 29 + 7) % 100) / 100 * 0.45;
    const digest = crypto.createHash("sha256").update(`cc-5day:${studentId}:${subjectCode}:${date}`).digest();
    const sessionRand = digest.readUInt32BE(0) / 0xffffffff;
    return baseline + sessionRand * 0.55;
}

function cleanDemoText(str) {
    return String(str || "")
        .replace(/^\[?Demo Notice\]?\s*:?\s*/i, "")
        .replace(/^\[?Demo Event\]?\s*:?\s*/i, "")
        .replace(/^\[?Demo\]?\s*:?\s*/i, "")
        .replace(/\bDemo\b/gi, "")
        .replace(/\s{2,}/g, " ")
        .trim();
}

function seedFiveDayAttendance(options = {}) {
    const args = process.argv.slice(2);
    if (process.env.NODE_ENV === "production" && !args.includes("--force-production") && !options.force) {
        throw new Error("Refusing to seed sample attendance when NODE_ENV=production.");
    }

    let dbPath = options.dbPath || process.env.DB_PATH || path.join(__dirname, "..", "database", "campusconnect.db");
    const dbArgIdx = args.indexOf("--db");
    if (dbArgIdx !== -1 && args[dbArgIdx + 1]) {
        dbPath = path.resolve(args[dbArgIdx + 1]);
    }
    if (!fs.existsSync(dbPath)) {
        throw new Error(`Database file not found: ${dbPath}`);
    }

    const doReset = options.reset ?? args.includes("--reset");
    const cleanLabels = options.cleanNoticesEvents ?? args.includes("--clean-notices-events");

    const db = new Database(dbPath);
    db.pragma("foreign_keys = ON");

    try {
        // Ensure timing columns exist if script runs before updated server startup.
        const cols = db.prepare("PRAGMA table_info(attendance)").all().map(c => c.name);
        if (!cols.includes("start_time")) db.exec("ALTER TABLE attendance ADD COLUMN start_time TEXT DEFAULT ''");
        if (!cols.includes("end_time")) db.exec("ALTER TABLE attendance ADD COLUMN end_time TEXT DEFAULT ''");

        const subjects = db.prepare("SELECT id, code, name FROM subjects").all();
        const subjectMap = Object.fromEntries(subjects.map(s => [s.code, s]));

        const runTx = db.transaction(() => {
            let deletedPrevious = 0;
            if (doReset) {
                deletedPrevious = db.prepare("DELETE FROM attendance").run().changes;
            }

            const enrolledStmt = db.prepare(`
                SELECT u.id
                FROM enrollments e
                JOIN users u ON u.id = e.student_id
                WHERE e.subject_id = ? AND u.role = 'student'
                ORDER BY u.id ASC
            `);

            const upsertStmt = db.prepare(`
                INSERT INTO attendance(student_id, subject_id, subject, date, start_time, end_time, status, created_at, updated_at)
                VALUES(?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ON CONFLICT(student_id, subject_id, date) WHERE subject_id IS NOT NULL
                DO UPDATE SET
                    subject = excluded.subject,
                    start_time = excluded.start_time,
                    end_time = excluded.end_time,
                    status = excluded.status,
                    updated_at = CURRENT_TIMESTAMP
            `);

            let insertedOrUpdated = 0;
            for (const slot of FIVE_DAY_TIMETABLE) {
                const subj = subjectMap[slot.subjectCode];
                if (!subj) continue;
                const students = enrolledStmt.all(subj.id).map(r => r.id);
                if (!students.length) continue;

                const ranked = students
                    .map(id => ({ id, score: deterministicScore(id, subj.code, slot.date) }))
                    .sort((a, b) => b.score - a.score);

                const presentQuota = Math.round(students.length * slot.targetRatio);
                const presentIds = new Set(ranked.slice(0, presentQuota).map(x => x.id));

                for (const studentId of students) {
                    const status = presentIds.has(studentId) ? "Present" : "Absent";
                    upsertStmt.run(studentId, subj.id, subj.name, slot.date, slot.startTime, slot.endTime, status);
                    insertedOrUpdated++;
                }
            }

            let cleanedNotices = 0;
            let cleanedEvents = 0;
            if (cleanLabels) {
                const updN = db.prepare("UPDATE notices SET title=?, content=?, updated_at=CURRENT_TIMESTAMP WHERE id=?");
                for (const n of db.prepare("SELECT id, title, content FROM notices").all()) {
                    const nt = cleanDemoText(n.title);
                    const nc = cleanDemoText(n.content);
                    if (nt !== n.title || nc !== n.content) {
                        updN.run(nt, nc, n.id);
                        cleanedNotices++;
                    }
                }
                const updE = db.prepare("UPDATE events SET title=?, description=?, updated_at=CURRENT_TIMESTAMP WHERE id=?");
                for (const ev of db.prepare("SELECT id, title, description FROM events").all()) {
                    const et = cleanDemoText(ev.title);
                    const ed = cleanDemoText(ev.description);
                    if (et !== ev.title || ed !== ev.description) {
                        updE.run(et, ed, ev.id);
                        cleanedEvents++;
                    }
                }
                db.prepare(`
                    INSERT INTO app_metadata(key, value, updated_at)
                    VALUES('clean_demo_labels_v1', 'done', CURRENT_TIMESTAMP)
                    ON CONFLICT(key) DO UPDATE SET value='done', updated_at=CURRENT_TIMESTAMP
                `).run();
            }

            return { deletedPrevious, insertedOrUpdated, cleanedNotices, cleanedEvents };
        });

        const summary = runTx();
        const subjectBreakdown = db.prepare(`
            SELECT
                s.code,
                s.name,
                COUNT(DISTINCT a.date) AS classes,
                COUNT(a.id) AS total_records,
                COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) AS present_count,
                COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
            FROM subjects s
            LEFT JOIN attendance a ON a.subject_id = s.id
            GROUP BY s.id
            ORDER BY s.id ASC
        `).all().map(r => ({
            ...r,
            percentage: r.total_records ? Number(((r.present_count / r.total_records) * 100).toFixed(1)) : 0
        }));

        return { dbPath, timetable: FIVE_DAY_TIMETABLE, summary, subjectBreakdown };
    } finally {
        db.close();
    }
}

if (require.main === module) {
    const result = seedFiveDayAttendance();
    console.log(JSON.stringify(result, null, 2));
}

module.exports = { FIVE_DAY_TIMETABLE, seedFiveDayAttendance };
