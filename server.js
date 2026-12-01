require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

const app = express();
const PORT = process.env.PORT || 5000;

if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET missing");
}

fs.mkdirSync(path.join(__dirname, "database"), { recursive: true });

const db = new Database(
    path.join(__dirname, "database", "campusconnect.db")
);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

app.use(cors());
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

const adminEmail = "admin@campusconnect.com";

if (!db.prepare("SELECT id FROM users WHERE email=?").get(adminEmail)) {
    db.prepare(`
        INSERT INTO users(name,email,password,role)
        VALUES(?,?,?,?)
    `).run(
        "Campus Administrator",
        adminEmail,
        bcrypt.hashSync("Admin@123", 12),
        "admin"
    );
}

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

app.post("/api/register",(req,res) => {
    try {
        const {name,email,password} = req.body;

        if (!name || !email || !password || password.length < 8) {
            return res.status(400).json({
                success:false,
                message:"Enter name, email and password of at least 8 characters"
            });
        }

        const result = db.prepare(`
            INSERT INTO users(name,email,password,role)
            VALUES(?,?,?,'student')
        `).run(
            name.trim(),
            email.trim().toLowerCase(),
            bcrypt.hashSync(password,12)
        );

        res.status(201).json({
            success:true,
            message:"Student registered",
            studentId:result.lastInsertRowid
        });
    } catch(error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({
                success:false,
                message:"Email already registered"
            });
        }

        res.status(500).json({
            success:false,
            message:"Registration failed"
        });
    }
});

app.post("/api/login",(req,res) => {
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

app.get("/api/students",authenticate,adminOnly,(req,res) => {
    const students = db.prepare(`
        SELECT id,name,email FROM users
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

app.use("/api",(req,res) => {
    res.status(404).json({success:false,message:"API not found"});
});

app.use((err,req,res,next) => {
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
