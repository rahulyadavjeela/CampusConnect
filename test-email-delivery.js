require("dotenv").config();
const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT),
  secure: process.env.SMTP_SECURE === "true",
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS
  }
});

async function main() {
  const result = await transporter.sendMail({
    from: `"CampusConnect" <${process.env.SMTP_USER}>`,
    to: process.env.SMTP_USER,
    subject: "CampusConnect SMTP Test",
    text: "Success! CampusConnect can now send email notifications and verification links."
  });

  console.log("EMAIL SENT SUCCESSFULLY");
  console.log("Message ID:", result.messageId);
  console.log("Recipient:", process.env.SMTP_USER);
}

main().catch(error => {
  console.error("EMAIL DELIVERY FAILED:", error.message);
  process.exitCode = 1;
});
