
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
const SEND_DELAY = 5000;
const MAX_RETRIES = 2;

function createTransport(email, password) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    requireTLS: true,

    pool: true,
    maxConnections: 1,
    maxMessages: 50,

    auth: {
      user: email.trim(),
      pass: password.replace(/\s/g, '')
    },

    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 30000
  });
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function clean(value) {
  return String(value || '').trim();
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

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function personalize(text, recipient) {
  return String(text || '')
    .replaceAll('{Name}', recipient.name || 'there')
    .replaceAll('{Email}', recipient.email);
}

// Escape HTML to prevent injected markup
function escapeHTML(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Printed-page email design
function createPrintedEmail(body) {
  const safeBody = escapeHTML(body);

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="UTF-8">
        <meta name="viewport"
              content="width=device-width, initial-scale=1.0">
      </head>

      <body style="
        margin:0;
        padding:25px 15px;
        background-color:#ffffff;
        color:#222222;
        font-family:Georgia,'Times New Roman',serif;
        font-size:15px;
        line-height:1.8;
      ">

        <table
          role="presentation"
          width="100%"
          cellspacing="0"
          cellpadding="0"
          border="0"
        >
          <tr>
            <td align="left">

              <table
                role="presentation"
                width="100%"
                style="max-width:600px;"
                cellspacing="0"
                cellpadding="0"
                border="0"
              >
                <tr>
                  <td style="
                    padding:5px 0;
                    font-family:Georgia,'Times New Roman',serif;
                    font-size:15px;
                    line-height:1.8;
                    color:#222222;
                    white-space:pre-wrap;
                    overflow-wrap:anywhere;
                  ">${safeBody}</td>
                </tr>
              </table>

            </td>
          </tr>
        </table>

      </body>
    </html>
  `;
}

// Retry temporary SMTP errors
async function sendWithRetry(transporter, options) {
  let lastError;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await transporter.sendMail(options);
    } catch (error) {
      lastError = error;

      const temporary =
        error.responseCode >= 400 &&
        error.responseCode < 500;

      if (!temporary || attempt === MAX_RETRIES) {
        break;
      }

      await wait(3000 * (attempt + 1));
    }
  }

  throw lastError;
}

// Gmail verification
app.post('/api/verify', async (req, res) => {
  const { email, appPassword } = req.body;

  if (!email || !appPassword) {
    return res.status(400).json({
      success: false,
      message: 'Gmail and App Password required'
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

// Send emails
app.post('/api/send', async (req, res) => {
  const {
    email,
    appPassword,
    senderName,
    subject,
    messageBody,
    recipients,
    consent
  } = req.body;

  if (!email || !appPassword || !subject || !messageBody) {
    return res.status(400).json({
      success: false,
      error: 'All fields are required'
    });
  }

  if (consent !== true) {
    return res.status(400).json({
      success: false,
      error: 'Recipient consent is required'
    });
  }

  if (!Array.isArray(recipients) ||
      recipients.length === 0) {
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

  if (validRecipients.length === 0) {
    return res.status(400).json({
      success: false,
      error: 'No valid email addresses found'
    });
  }

  const transporter = createTransport(email, appPassword);
  const results = [];

  try {
    await transporter.verify();

    for (let i = 0; i < validRecipients.length; i++) {
      const recipient = validRecipients[i];

      const personalizedSubject =
        personalize(subject, recipient);

      const personalizedBody =
        personalize(messageBody, recipient);

      const htmlBody =
        createPrintedEmail(personalizedBody);

      try {
        const info = await sendWithRetry(transporter, {
          from: senderName
            ? `"${senderName.replace(/["\r\n]/g, '')}" <${email}>`
            : email,

          to: recipient.email,
          replyTo: email,

          subject: personalizedSubject,

          text: personalizedBody,
          html: htmlBody
        });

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

      // Five-second interval between recipients
      if (i < validRecipients.length - 1) {
        await wait(SEND_DELAY);
      }
    }

    const sent = results.filter(r => r.success).length;

    return res.json({
      success: true,
      total: results.length,
      sent,
      failed: results.length - sent,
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
  console.log(`Mailer running on port ${PORT}`);
});

export default app;
