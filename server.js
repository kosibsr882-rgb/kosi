
import 'dotenv/config';
import express from 'express';
import nodemailer from 'nodemailer';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

const SITE_PASSWORD = process.env.SITE_PASSWORD || '';
const TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || '';

let stopRequested = false;

// Express setup
app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Home page
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Turnstile verification
async function verifyTurnstile(token, ip) {
  if (!TURNSTILE_SECRET_KEY) return true;
  if (!token) return false;

  try {
    const data = new URLSearchParams();
    data.append('secret', TURNSTILE_SECRET_KEY);
    data.append('response', token);

    if (ip) data.append('remoteip', ip);

    const response = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        body: data
      }
    );

    const result = await response.json();
    return result.success === true;
  } catch {
    return false;
  }
}

// Create Gmail transporter
function createTransporter(email, appPassword) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    requireTLS: true,
    auth: {
      user: email.trim().toLowerCase(),
      pass: appPassword.replace(/\s/g, '')
    },
    connectionTimeout: 30000,
    socketTimeout: 35000
  });
}

// Recipient parser
function parseRecipient(input) {
  let email = '';
  let name = '';

  if (typeof input === 'object' && input !== null) {
    email = (input.email || input.recipient || '').trim();
    name = (
      input.name ||
      input.fullName ||
      input.first_name ||
      ''
    ).trim();
  } else if (typeof input === 'string') {
    const value = input.trim();

    const match = value.match(/^(?:"?([^"]*)"?\s)?<([^>]+)>$/);

    if (match) {
      name = (match[1] || '').trim();
      email = match[2].trim();
    } else if (value.includes(',')) {
      const parts = value.split(',');

      if (parts[0].includes('@')) {
        email = parts[0].trim();
        name = parts.slice(1).join(',').trim();
      } else {
        name = parts[0].trim();
        email = parts[1].trim();
      }
    } else {
      email = value;
    }
  }

  if (!name && email.includes('@')) {
    name = email.split('@')[0].replace(/[0-9_.-]/g, ' ');
  }

  name = name
    .split(/\s+/)
    .filter(Boolean)
    .map(word =>
      word.charAt(0).toUpperCase() +
      word.slice(1).toLowerCase()
    )
    .join(' ');

  return {
    email: email.toLowerCase(),
    name,
    firstName: name.split(' ')[0] || '',
    domain: email.includes('@') ? email.split('@')[1] : ''
  };
}

// Spintax
function parseSpintax(text) {
  if (!text) return '';

  let result = String(text);
  const regex = /\{([^{}]+)\}/;

  let count = 0;

  while (regex.test(result) && count < 35) {
    result = result.replace(regex, (_, choices) => {
      const options = choices.split('|');

      return options[
        Math.floor(Math.random() * options.length)
      ].trim();
    });

    count++;
  }

  return result.replace(/[{}]/g, '').trim();
}

// Personalization
function personalize(template, recipient) {
  if (!template) return '';

  let content = parseSpintax(template);

  content = content.replace(/{Name}/gi, recipient.name || 'there');
  content = content.replace(/{FirstName}/gi, recipient.firstName || 'there');
  content = content.replace(/{First_Name}/gi, recipient.firstName || 'there');
  content = content.replace(/{Email}/gi, recipient.email);
  content = content.replace(/{Domain}/gi, recipient.domain);

  return content;
}

// Basic HTML to text conversion
function cleanPlainText(html) {
  return String(html || '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .trim();
}

// Authentication
app.post('/api/auth', (req, res) => {
  const { password } = req.body;

  if (SITE_PASSWORD && password === SITE_PASSWORD) {
    return res.json({
      success: true,
      message: 'Authorized'
    });
  }

  return res.status(401).json({
    success: false,
    message: 'Unauthorized Password'
  });
});

// Verify Gmail account
app.post('/api/verify', async (req, res) => {
  const { email, appPassword, cfToken } = req.body;

  if (!email || !appPassword) {
    return res.status(400).json({
      success: false,
      message: 'Email and App Password required'
    });
  }

  const isHuman = await verifyTurnstile(
    cfToken,
    req.ip
  );

  if (!isHuman) {
    return res.status(403).json({
      success: false,
      message: 'Security verification failed'
    });
  }

  let transporter;

  try {
    transporter = createTransporter(email, appPassword);

    await transporter.verify();

    return res.json({
      success: true,
      message: 'SMTP verified successfully'
    });

  } catch (error) {
    return res.status(401).json({
      success: false,
      message: error.message || 'SMTP verification failed'
    });

  } finally {
    if (transporter) transporter.close();
  }
});

// Send emails with live progress
app.post('/api/send-stream', async (req, res) => {
  const {
    email,
    appPassword,
    senderName,
    subject,
    messageBody,
    recipients,
    cfToken
  } = req.body;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  const sendEvent = (data) => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    }
  };

  if (
    !email ||
    !appPassword ||
    !Array.isArray(recipients) ||
    recipients.length === 0 ||
    recipients.length > 100
  ) {
    sendEvent({
      success: false,
      error: 'Invalid request or recipient limit exceeded (maximum 100)'
    });

    res.end();
    return;
  }

  const isHuman = await verifyTurnstile(
    cfToken,
    req.ip
  );

  if (!isHuman) {
    sendEvent({
      success: false,
      error: 'Security verification failed'
    });

    res.end();
    return;
  }

  let transporter;

  stopRequested = false;

  const keepAlive = setInterval(() => {
    if (!res.destroyed && !res.writableEnded) {
      res.write(': keep-alive\n\n');
    }
  }, 15000);

  res.on('close', () => {
    stopRequested = true;
  });

  try {
    transporter = createTransporter(email, appPassword);

    await transporter.verify();

    const cleanSenderName = (senderName || '')
      .replace(/["\r\n]/g, '')
      .trim();

    for (const rawRecipient of recipients) {

      if (stopRequested) {
        sendEvent({
          success: false,
          error: 'Stopped by user'
        });
        break;
      }

      const recipient = parseRecipient(rawRecipient);

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.email)) {
        sendEvent({
          success: false,
          recipient: recipient.email,
          error: 'Invalid email address'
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

        const isHtml = /<[a-z][\s\S]*>/i.test(personalizedBody);

        const html = isHtml
          ? personalizedBody
          : personalizedBody
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/\n/g, '<br>');

        await transporter.sendMail({
          from: cleanSenderName
            ? `"${cleanSenderName}" <${email}>`
            : email,

          to: recipient.email,
          replyTo: email,

          subject: personalizedSubject || 'No Subject',

          html,

          text: isHtml
            ? cleanPlainText(personalizedBody)
            : personalizedBody,

          encoding: 'utf-8'
        });

        sendEvent({
          success: true,
          recipient: recipient.email,
          name: recipient.name
        });

      } catch (error) {
        sendEvent({
          success: false,
          recipient: recipient.email,
          error: error.message
        });
      }
    }

  } catch (error) {
    sendEvent({
      success: false,
      error: error.message
    });

  } finally {
    clearInterval(keepAlive);

    if (transporter) transporter.close();

    if (!res.destroyed && !res.writableEnded) {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  }
});

// Stop sending
app.post('/api/stop', (req, res) => {
  stopRequested = true;

  res.json({
    success: true,
    message: 'Sending process stopped'
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`Mailer server running on port ${PORT}`);
});

export default app;
