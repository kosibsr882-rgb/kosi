
const CONCURRENCY = 3;
const MAX_RETRIES = 2;

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isTemporaryError(error) {
  const temporaryCodes = [421, 450, 451, 452, 454];

  const temporaryNetworkErrors = [
    'ETIMEDOUT',
    'ECONNECTION',
    'ESOCKET',
    'ECONNRESET',
    'EAI_AGAIN'
  ];

  return (
    temporaryCodes.includes(Number(error.responseCode)) ||
    temporaryNetworkErrors.includes(error.code)
  );
}

async function sendWithRetry(transporter, mailOptions) {
  let lastError;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await transporter.sendMail(mailOptions);
    } catch (error) {
      lastError = error;

      if (!isTemporaryError(error) || attempt === MAX_RETRIES) {
        break;
      }

      await wait(1000 * Math.pow(2, attempt));
    }
  }

  throw lastError;
}

async function processEmails(transporter, recipients, createMailOptions) {
  if (!Array.isArray(recipients)) {
    throw new Error('Recipients must be an array');
  }

  const results = new Array(recipients.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex++;

      if (index >= recipients.length) {
        return;
      }

      const recipient = recipients[index];

      try {
        const mailOptions = createMailOptions(recipient, index);

        const info = await sendWithRetry(
          transporter,
          mailOptions
        );

        results[index] = {
          success: true,
          recipient: recipient.email,
          messageId: info.messageId
        };
      } catch (error) {
        results[index] = {
          success: false,
          recipient: recipient.email,
          error: error.message
        };
      }
    }
  }

  const workerCount = Math.min(
    CONCURRENCY,
    recipients.length
  );

  await Promise.all(
    Array.from(
      { length: workerCount },
      () => worker()
    )
  );

  const sent = results.filter(
    result => result?.success
  ).length;

  return {
    total: results.length,
    sent,
    failed: results.length - sent,
    results
  };
}

export {
  processEmails,
  sendWithRetry
};
