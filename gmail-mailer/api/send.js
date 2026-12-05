
import nodemailer from 'nodemailer';

function clean(value) {
  return String(value || '').trim();
}

function escapeHTML(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function personalize(text, recipient) {
  return String(text || '')
    .replaceAll('{Name}', recipient.name || 'there')
    .replaceAll('{Email}', recipient.email);
}

function createPrintedEmail(message) {
  const safeMessage = escapeHTML(message);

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
      background:#ffffff;
      color:#222222;
      font-family:Georgia,'Times New Roman',serif;
      font-size:15px;
      line-height:1.8;
    ">

      <table width="100%" cellspacing="0" cellpadding="0">
        <tr>
          <td align="left">

            <table
              width="100%"
              style="max-width:600px"
              cellspacing="0"
              cellpadding="0"
            >
              <tr>
                <td style="
                  white-space:pre-wrap;
                  overflow-wrap:anywhere;
                ">
                  ${safeMessage}
                </td>
              </tr>
            </table>

          </td>
        </tr>
      </table>

    </body>
    </html>
  `;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Method not allowed'
    });
  }

  const {
    accessKey,
    recipient,
    subject,
    messageBody,
    consent
  } = req.body || {};

  if (!process.env.MAILER_ACCESS_KEY ||
      accessKey !== process.env.MAILER_ACCESS_KEY) {
    return res.status(401).json({
      success: false,
      error: 'Invalid access key'
    });
  }

  if (consent !== true) {
    return res.status(400).json({
      success: false,
      error: 'Recipient consent is required'
    });
  }

  const name = clean(recipient?.name);
  const email = clean(recipient?.email);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({
      success: false,
      error: 'Invalid recipient email'
    });
  }

  if (!subject || !messageBody) {
    return res.status(400).json({
      success: false,
      error: 'Subject and message are required'
    });
  }

  if (String(subject).length > 200 ||
      String(messageBody).length > 10000) {
    return res.status(400).json({
      success: false,
      error: 'Email content is too long'
    });
  }

  const senderEmail = process.env.GMAIL_USER;
  const password = process.env.GMAIL_APP_PASSWORD;

  if (!senderEmail || !password) {
    return res.status(500).json({
      success: false,
      error: 'Gmail credentials are missing'
    });
  }

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    requireTLS: true,
    auth: {
      user: senderEmail,
      pass: password.replace(/\s/g, '')
    },
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 30000
  });

  const person = { name, email };

  const finalSubject = personalize(subject, person);
  const finalBody = personalize(messageBody, person);

  try {
    const info = await transporter.sendMail({
      from: `"${(process.env.SENDER_NAME || 'Mailer')
        .replace(/["\r\n]/g, '')}" <${senderEmail}>`,

      to: email,
      replyTo: senderEmail,
      subject: finalSubject,
      text: finalBody,
      html: createPrintedEmail(finalBody)
    });

    return res.status(200).json({
      success: true,
      recipient: email,
      messageId: info.messageId,
      message: 'Email accepted by SMTP server'
    });

  } catch (error) {
    console.error('SMTP error:', error.message);

    return res.status(502).json({
      success: false,
      recipient: email,
      error: error.message
    });

  } finally {
    transporter.close();
  }
}
