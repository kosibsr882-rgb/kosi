
import "dotenv/config";
import express from "express";
import nodemailer from "nodemailer";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

// Email validation
function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Personalization
function personalize(text, recipient) {
  return String(text || "")
    .replace(/\{Name\}/gi, recipient.name || "there")
    .replace(/\{Email\}/gi, recipient.email);
}

// Home page
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "Gmail Mailer Server Running"
  });
});

// Verify Gmail SMTP
app.post("/api/verify", async (req, res) => {
  const { email, appPassword } = req.body || {};

  if (!email || !appPassword || !isValidEmail(email)) {
    return res.status(400).json({
      success: false,
      message: "Valid Gmail and App Password required"
    });
  }

  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 587,
    secure: false,
    requireTLS: true,
    auth: {
      user: email.trim().toLowerCase(),
      pass: appPassword.replace(/\s+/g, "")
    },
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 30000
  });

  try {
    await transporter.verify();

    return res.json({
      success: true,
      message: "Gmail SMTP verified successfully"
    });

  } catch (error) {
    return res.status(401).json({
      success: false,
      message: error.message || "Gmail SMTP verification failed"
    });

  } finally {
    transporter.close();
  }
});

// Send emails
app.post("/api/send", async (req, res) => {
  const {
    email,
    appPassword,
    senderName,
    subject,
    messageBody,
    recipients,
    isHtml,
    consent
  } = req.body || {};

  // Validate request
  if (
    !email ||
    !appPassword ||
    !subject ||
    !messageBody ||
    !Array.isArray(recipients) ||
    recipients.length === 0
  ) {
    return res.status(400).json({
      success: false,
      error: "Please complete all required fields"
    });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({
      success: false,
      error: "Invalid sender email"
    });
  }

  if (consent !== true) {
    return res.status(400).json({
      success: false,
      error: "Recipient consent confirmation required"
    });
  }

  if (recipients.length > 10) {
    return res.status(400).json({
      success: false,
      error: "Maximum 10 recipients per request"
    });
  }

  const cleanEmail = email.trim().toLowerCase();

  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 587,
    secure: false,
    requireTLS: true,
    auth: {
      user: cleanEmail,
      pass: appPassword.replace(/\s+/g, "")
    },
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 30000
  });

  const results = [];

  try {
    await transporter.verify();

    for (const item of recipients) {
      const recipient = typeof item === "string"
        ? {
            name: "",
            email: item.trim()
          }
        : {
            name: String(item?.name || "").trim(),
            email: String(item?.email || "").trim()
          };

      if (!isValidEmail(recipient.email)) {
        results.push({
          success: false,
          recipient: recipient.email,
          error: "Invalid recipient email"
        });

        continue;
      }

      try {
        const personalizedSubject = personalize(
          subject,
          recipient
        );

        const personalizedBody = personalize(
          messageBody,
          recipient
        );

        const mailOptions = {
          from: {
            name: String(senderName || "")
              .replace(/[\r\n"]/g, "")
              .slice(0, 100),
            address: cleanEmail
          },

          to: recipient.email,

          replyTo: cleanEmail,

          subject: personalizedSubject,

          text: isHtml
            ? personalizedBody.replace(/<[^>]*>/g, " ")
            : personalizedBody,

          headers: {
            "X-Application": "Gmail Mailer"
          }
        };

        if (isHtml === true) {
          mailOptions.html = personalizedBody;
        }

        const info = await transporter.sendMail(mailOptions);

        results.push({
          success: true,
          recipient: recipient.email,
          messageId: info.messageId
        });

      } catch (error) {
        results.push({
          success: false,
          recipient: recipient.email,
          error: error.message
        });
      }
    }

    const sent = results.filter(
      item => item.success
    ).length;

    const failed = results.length - sent;

    return res.json({
      success: true,
      total: results.length,
      sent,
      failed,
      results
    });

  } catch (error) {
    return res.status(401).json({
      success: false,
      error: error.message || "SMTP connection failed"
    });

  } finally {
    transporter.close();
  }
});

// Vercel serverless export
if (process.env.VERCEL !== "1") {
  app.listen(PORT, () => {
    console.log(`Mailer running on port ${PORT}`);
  });
}

export default app;
