
import 'dotenv/config';
import express from 'express';
import nodemailer from 'nodemailer';
import path from 'path';
import { fileURLToPath } from 'url';

const app = express();
const PORT = process.env.PORT || 3000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Sending configuration
const MAX_RECIPIENTS = 10;
const CONCURRENCY = 2;
const MAX_RETRIES = 2;
const SEND_DELAY = 300;

// Gmail SMTP transporter
function createTransport(email, password) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    requireTLS: true,

    pool: true,
    maxConnections: CONCURRENCY,
    maxMessages: 100,

    auth: {
      user: email.trim(),
      pass: password.replace(/\s/g, '')
    },

    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 60000
  });
}

// Helpers
function clean(value) {
  return String(value || '').trim();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizeRecipient(item) {
  if (typeof item === 'string') {
    return {
      name: '',
      email: item.trim()
    };
  }

  return {
    name: clean(item.name),
    email: clean(item.email || item.recipient)
  };
}

function personalize(text, recipient) {
  return String(text || '')
    .replaceAll('{Name}', recipient.name || 'there')
    .replaceAll('{Email}', recipient.email);
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
    .trim();
}

// Stylish HTML email template
function createStyledEmail(content, styles = {}) {
  const fontFamily = styles.fontFamily || 'Arial, sans-serif';
  const fontSize = Number(styles.fontSize) || 16;
  const textColor = /^#[0-9a-fA-F]{6}$/.test(styles.textColor || '')
    ? styles.textColor
    : '#333333';

  const backgroundColor =
    /^#[0-9a-fA-F]{6}$/.test(styles.backgroundColor || '')
      ? styles.backgroundColor
      : '#ffffff';

  const safeAlignment = ['left', 'center', 'right'].includes(styles.alignment)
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
        text-align: ${safeAlignment};
        overflow-wrap: break-word;
      }

      h1 {
        font-size: 28px;
        font-weight: bold;
        line-height: 1.3;
      }

      h2 {
        font-size: 22px;
        font-weight: bold;
      }

      h3 {
        font-size: 18px;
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
  </html>`;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Retry only known temporary SMTP response errors
async function sendWithRetry(transporter, mailOptions) {
  let lastError;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await transporter.sendMail(mailOptions);
    } catch (error) {
      lastError = error;

      const temporaryCodes = [421, 450, 451, 452];
      const temporary = temporaryCodes.includes(
        Number(error.responseCode)
      );

      if (!temporary || attempt === MAX_RETRIES) {
        break;
      }

      await wait(1200 * (attempt + 1));
    }
  }

  throw lastError;
}

// Gmail verification
app.post('/api/verify', async (req, res) => {
  const email = clean(req.body.email);
  const appPassword = clean(req.body.appPassword);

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

// Email sending API
app.post('/api/send', async (req, res) => {
  const {
    email,
    appPassword,
    senderName,
    subject,
    messageBody,
    recipients,
    isHtml,
    consent,
    styles
  } = req.body;

  const gmail = clean(email);
  const password = clean(appPassword);
  const mailSubject = clean(subject);
  const body = String(messageBody || '');

  if (
    !isValidEmail(gmail) ||
    !password ||
    !mailSubject ||
    !body.trim()
  ) {
    return res.status(400).json({
      success: false,
      error: 'Valid Gmail, password, subject and message required'
    });
  }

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

  const validRecipients = recipients
    .map(normalizeRecipient)
    .filter(r => isValidEmail(r.email));

  if (!validRecipients.length) {
    return res.status(400).json({
      success: false,
      error: 'No valid email addresses found'
    });
  }

  // Remove duplicate email addresses
  const uniqueRecipients = [
    ...new Map(
      validRecipients.map(r => [r.email.toLowerCase(), r])
    ).values()
  ];

  const transporter = createTransport(gmail, password);
  const results = [];

  try {
    await transporter.verify();

    let nextIndex = 0;

    async function worker() {
      while (nextIndex < uniqueRecipients.length) {
        const index = nextIndex++;
        const recipient = uniqueRecipients[index];

        const personalizedSubject =
          personalize(mailSubject, recipient);

        const personalizedBody =
          personalize(body, recipient);

        let htmlContent;

        if (isHtml === true) {
          htmlContent = createStyledEmail(
            personalizedBody,
            styles || {}
          );
        } else {
          htmlContent = createStyledEmail(
            `<p>${escapeHtml(personalizedBody).replace(/\r?\n/g, '<br>')}</p>`,
            styles || {}
          );
        }

        try {
          await sendWithRetry(transporter, {
            from: senderName
              ? `"${clean(senderName).replace(/["\r\n]/g, '')}" <${gmail}>`
              : gmail,

            to: recipient.email,
            replyTo: gmail,

            subject: personalizedSubject,

            text: isHtml === true
              ? stripHtml(personalizedBody)
              : personalizedBody,

            html: htmlContent,

            headers: {
              'X-Mailer': 'Professional Email Sender'
            }
          });

          results[index] = {
            success: true,
            recipient: recipient.email
          };

        } catch (error) {
          results[index] = {
            success: false,
            recipient: recipient.email,
            error: error.message
          };
        }

        await wait(SEND_DELAY);
      }
    }

    // Controlled parallel sending
    const workerCount = Math.min(
      CONCURRENCY,
      uniqueRecipients.length
    );

    await Promise.all(
      Array.from({ length: workerCount }, () => worker())
    );

    const sent = results.filter(r => r?.success).length;
    const failed = results.length - sent;

    return res.json({
      success: true,
      total: results.length,
      sent,
      failed,
      results
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message,
      results
    });

  } finally {
    transporter.close();
  }
});

// Homepage
app.get('/', (req, res) => {
  res.sendFile(
    path.join(__dirname, 'public', 'index.html')
  );
});

app.listen(PORT, () => {
  console.log(`Professional Mailer running on port ${PORT}`);
});

export default app;
