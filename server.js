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

function createTransport(email, password) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    requireTLS: true,
    auth: {
      user: email.trim(),
      pass: password.replace(/\s/g, '')
    },
    connectionTimeout: 20000,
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

function personalize(text, recipient) {
  return String(text || '')
    .replaceAll('{Name}', recipient.name || 'there')
    .replaceAll('{Email}', recipient.email);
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

// Email sending
app.post('/api/send', async (req, res) => {
  const {
    email,
    appPassword,
    senderName,
    subject,
    messageBody,
    recipients,
    isHtml,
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

  if (!Array.isArray(recipients) || recipients.length === 0) {
    return res.status(400).json({
      success: false,
      error: 'Recipients are required'
    });
  }

  // Conservative request limit
  if (recipients.length > 10) {
    return res.status(400).json({
      success: false,
      error: 'Maximum 10 recipients per request'
    });
  }

  const validRecipients = recipients
    .map(normalizeRecipient)
    .filter(r => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email));

  if (!validRecipients.length) {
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

      try {
        await transporter.sendMail({
          from: senderName
            ? `"${senderName.replace(/["\r\n]/g, '')}" <${email}>`
            : email,

          to: recipient.email,

          replyTo: email,

          subject: personalizedSubject,

          text: isHtml
            ? personalizedBody.replace(/<[^>]*>/g, ' ')
            : personalizedBody,

          ...(isHtml
            ? { html: personalizedBody }
            : {})
        });

        results.push({
          success: true,
          recipient: recipient.email
        });

      } catch (error) {
        results.push({
          success: false,
          recipient: recipient.email,
          error: error.message
        });
      }

      // Pace delivery and avoid rapid bursts
      if (i < validRecipients.length - 1) {
        await wait(2000);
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

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Mailer running on port ${PORT}`);
});

export default app;
