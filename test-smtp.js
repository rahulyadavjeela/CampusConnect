require("dotenv").config();
const nodemailer = require("nodemailer");

const host = process.env.SMTP_HOST;
const port = Number(process.env.SMTP_PORT);

console.log("SMTP configuration check:");
console.log("Host:", host || "MISSING");
console.log("Port:", port || "MISSING");
console.log("Username:", process.env.SMTP_USER ? "Configured" : "MISSING");
console.log("Password:", process.env.SMTP_PASS ? "Configured" : "MISSING");
console.log("APP_URL:", process.env.APP_URL || "MISSING");

if (!host || !port || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
  console.error("Missing required SMTP configuration.");
  process.exit(1);
}

const transporter = nodemailer.createTransport({
  host,
  port,
  secure: process.env.SMTP_SECURE === "true" || port === 465,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS
  },
  connectionTimeout: 15000,
  greetingTimeout: 15000,
  socketTimeout: 20000
});

transporter.verify()
  .then(() => {
    console.log("SUCCESS: SMTP server connection and authentication verified.");
  })
  .catch(error => {
    console.error("SMTP FAILED");
    console.error("Code:", error.code || "Unknown");
    console.error("Response:", error.responseCode || "Unavailable");
    console.error("Message:", error.message);
    process.exitCode = 1;
  });
