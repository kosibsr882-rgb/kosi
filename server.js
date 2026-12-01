
import 'dotenv/config';
import express from 'express';
import nodemailer from 'nodemailer';
import path from 'path';
import { fileURLToPath } from 'url';

import { processEmails } from './worker.js';

const app = express();
const PORT = process.env.PORT || 3000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ======================================
// SENDING CONFIGURATION
// ======================================

const MAX_RECIPIENTS = 25;
const CONCURRENCY = 3;
const SMTP_RATE_LIMIT = 3;
const SMTP_RATE_DELTA = 1000;
const MAX_RETRIES = 2;

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ======================================
// HELPERS
// ======================================

function clean(value) {
  return String(value ?? '').trim();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeRecipient(item) {
  if (typeof item === 'string') {
    return {
      name: '',
      email: clean(item)
    };
  }

  if (!item || typeof item !== 'object') {
    return { name: '', email: '' };
  }

  return {
    name: clean(item.name),
    email: clean(item.email || item.recipient)
  };
}

function personalize(text, recipient, html = false) {
  const name = recipient.name || 'there';

  return String(text || '')
    .replaceAll(
      '{Name}',
      html ? escapeHtml(name) : name
    )
    .replaceAll(
      '{Email}',
      html
        ? escapeHtml(recipient.email)
        : recipient.email
    );
}

function stripHtml(html) {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
}

// ======================================
// EMAIL TEMPLATE
// ======================================

function createStyledEmail(content, styles = {}) {
  const fonts = [
    'Arial, sans-serif',
    'Verdana, sans-serif',
    'Georgia, serif',
    'Tahoma, sans-serif',
    'Helvetica, sans-serif',
    'Trebuchet MS, sans-serif'
  ];

  const fontFamily = fonts.includes(styles.fontFamily)
    ? styles.fontFamily
    : 'Arial, sans-serif';

  const size = Number(styles.fontSize) || 16;
  const fontSize = Math.min(24, Math.max(12, size));

  const textColor = /^#[0-9a-fA-F]{6}$/.test(styles.textColor || '')
    ? styles.textColor
    : '#333333';

  const backgroundColor =
    /^#[0-9a-fA-F]{6}$/.test(styles.backgroundColor || '')
      ? styles.backgroundColor
      : '#ffffff';

  const alignment = ['left', 'center', 'right'].includes(
    styles.alignment
  )
    ? styles.alignment
    : 'left';

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <style>
        body {
          margin: 0;
          padding: 20px;
          background: ${backgroundColor};
          font-family: ${fontFamily};
          color: ${textColor};
          font-size: ${fontSize}px;
          line-height: 1.7;
        }

        .email-content {
          max-width: 650px;
          margin: auto;
          text-align: ${alignment};
          overflow-wrap: break-word;
        }

        p {
          font-size: ${fontSize}px;
          line-height: 1.7;
          margin: 12px 0;
        }

        a {
          color: #2563eb;
        }

        @media only screen and (max-width: 600px) {
          body {
            padding: 12px;
          }
        }
      </style>
    </head>
    <body>
      <div class="email-content">
        ${content}
      </div>
    </body>
    </html>
  `;
}

// ======================================
// GMAIL SMTP
// ======================================

function createTransport(email, password) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    requireTLS: true,

    pool: true,

    // Maximum SMTP connections
    maxConnections: CONCURRENCY,

    // Reuse connections
    maxMessages: 100,

    // Maximum 3 messages per 1000ms
    rateLimit: SMTP_RATE_LIMIT,
    rateDelta: SMTP_RATE_DELTA,

    auth: {
      user: email.trim(),
      pass: password.replace(/\s/g, '')
    },

    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 60000
  });
}

// ======================================
// VERIFY GMAIL
// ======================================

app.post('/api/verify', async (req, res) => {
  const email = clean(req.body?.email);
  const appPassword = clean(req.body?.appPassword);

  if (!isValidEmail(email) || !appPassword) {
    return res.status(400).json({
      success: false,
      message: 'Valid Gmail and App Password required'
    });
  }

  const transporter = createTransport(email, appPassword);

  try {
    await transporter.verify();

    return res.json({
      success: true,
      message: 'Gmail SMTP verified successfully'
    });

  } catch (error) {
    return res.status(401).json({
      success: false,
      message: error.message
    });

  } finally {
    transporter.close();
  }
});

// ======================================
// SEND EMAIL API
// ======================================

app.post('/api/send', async (req, res) => {
  const data = req.body || {};

  const gmail = clean(data.email);
  const password = clean(data.appPassword);

  const senderName = clean(data.senderName)
    .replace(/["\r\n]/g, '');

  const subject = clean(data.subject)
    .replace(/[\r\n]/g, ' ');

  const body = String(data.messageBody || '');

  const recipients = data.recipients;
  const isHtml = data.isHtml === true;
  const consent = data.consent;
  const styles = data.styles || {};

  // Basic validation
  if (
    !isValidEmail(gmail) ||
    !password ||
    !subject ||
    !body.trim()
  ) {
    return res.status(400).json({
      success: false,
      error: 'Valid Gmail, password, subject and message required'
    });
  }

  // Consent required
  if (consent !== true) {
    return res.status(400).json({
      success: false,
      error: 'Recipient consent is required'
    });
  }

  if (!Array.isArray(recipients) || recipients.length === 0) {
    return res.status(400).json({
      success: false,
      error: 'Recipients are required'
    });
  }

  if (recipients.length > MAX_RECIPIENTS) {
    return res.status(400).json({
      success: false,
      error: `Maximum ${MAX_RECIPIENTS} recipients per request`
    });
  }

  // Normalize and validate recipients
  const validRecipients = recipients
    .map(normalizeRecipient)
    .filter(recipient => isValidEmail(recipient.email));

  if (validRecipients.length === 0) {
    return res.status(400).json({
      success: false,
      error: 'No valid email addresses found'
    });
  }

  // Remove duplicate recipients
  const uniqueRecipients = [
    ...new Map(
      validRecipients.map(recipient => [
        recipient.email.toLowerCase(),
        recipient
      ])
    ).values()
  ];

  const transporter = createTransport(gmail, password);

  try {
    await transporter.verify();

    // Build each recipient's individual message
    const report = await processEmails(
      transporter,
      uniqueRecipients,
      (recipient) => {
        const personalizedSubject = personalize(
          subject,
          recipient
        );

        const personalizedBody = personalize(
          body,
          recipient,
          isHtml
        );

        const htmlContent = isHtml
          ? createStyledEmail(personalizedBody, styles)
          : createStyledEmail(
              `<p>${escapeHtml(personalizedBody)
                .replace(/\r?\n/g, '<br>')}</p>`,
              styles
            );

        return {
          from: senderName
            ? `"${senderName}" <${gmail}>`
            : gmail,

          to: recipient.email,
          replyTo: gmail,

          subject: personalizedSubject,

          text: isHtml
            ? stripHtml(personalizedBody)
            : personalizedBody,

          html: htmlContent,

          headers: {
            'X-Mailer': 'Professional Email Sender'
          }
        };
      }
    );

    return res.status(200).json({
      success: report.failed === 0,
      total: report.total,
      sent: report.sent,
      failed: report.failed,
      results: report.results
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });

  } finally {
    transporter.close();
  }
});

// ======================================
// HOMEPAGE
// ======================================

app.get('/', (req, res) => {
  res.sendFile(
    path.join(__dirname, 'public', 'index.html')
  );
});

// ======================================
// VERCEL / LOCAL SERVER
// ======================================

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Email sender running on port ${PORT}`);
  });
}

export default app;
