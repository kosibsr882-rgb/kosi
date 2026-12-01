
/**
 * PROFESSIONAL EMAIL SENDER
 * Worker Module
 *
 * Maximum recipients per request: 25
 * Concurrent workers: 3
 * SMTP rate limit: 3 emails / second
 * Maximum retries: 2
 */

// ==========================================
// CONFIGURATION
// ==========================================

const CONCURRENCY = 3;
const MAX_RETRIES = 2;

const MAX_RECIPIENTS = 25;

// ==========================================
// DELAY HELPER
// ==========================================

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ==========================================
// TEMPORARY ERROR DETECTION
// ==========================================

function isTemporaryError(error) {

  const temporaryCodes = [
    421,
    450,
    451,
    452,
    454
  ];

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

// ==========================================
// EMAIL RETRY SYSTEM
// ==========================================

async function sendWithRetry(
  transporter,
  mailOptions
) {

  let lastError;

  for (
    let attempt = 0;
    attempt <= MAX_RETRIES;
    attempt++
  ) {

    try {

      const info = await transporter.sendMail(
        mailOptions
      );

      return info;

    } catch (error) {

      lastError = error;

      const temporary = isTemporaryError(error);

      // Stop retrying permanent errors
      if (
        !temporary ||
        attempt === MAX_RETRIES
      ) {
        break;
      }

      // Exponential retry delay
      const retryDelay =
        1000 * Math.pow(2, attempt);

      await wait(retryDelay);

    }

  }

  throw lastError;

}

// ==========================================
// EMAIL PROCESSING WORKER
// ==========================================

async function processEmails(
  transporter,
  recipients,
  createMailOptions
) {

  // Validate transporter
  if (
    !transporter ||
    typeof transporter.sendMail !== 'function'
  ) {
    throw new Error(
      'Valid Nodemailer transporter required'
    );
  }

  // Validate recipients
  if (!Array.isArray(recipients)) {
    throw new Error(
      'Recipients must be an array'
    );
  }

  if (recipients.length === 0) {
    throw new Error(
      'No recipients available'
    );
  }

  if (recipients.length > MAX_RECIPIENTS) {
    throw new Error(
      `Maximum ${MAX_RECIPIENTS} recipients allowed`
    );
  }

  if (typeof createMailOptions !== 'function') {
    throw new Error(
      'Mail options generator function required'
    );
  }

  // Results maintain original recipient order
  const results = new Array(recipients.length);

  let nextIndex = 0;

  // ========================================
  // WORKER FUNCTION
  // ========================================

  async function worker() {

    while (true) {

      // Assign next recipient
      const index = nextIndex++;

      if (index >= recipients.length) {
        return;
      }

      const recipient = recipients[index];

      try {

        // Generate personalized email
        const mailOptions = createMailOptions(
          recipient,
          index
        );

        if (!mailOptions || !mailOptions.to) {
          throw new Error(
            'Invalid email options'
          );
        }

        // Send with retry protection
        const info = await sendWithRetry(
          transporter,
          mailOptions
        );

        // Success result
        results[index] = {
          success: true,
          recipient: recipient.email,
          messageId: info.messageId || null
        };

      } catch (error) {

        // Failed result
        results[index] = {
          success: false,
          recipient: recipient.email || 'Unknown',
          error: error.message
        };

      }

    }

  }

  // ========================================
  // START CONTROLLED WORKERS
  // ========================================

  const workerCount = Math.min(
    CONCURRENCY,
    recipients.length
  );

  const workers = Array.from(
    { length: workerCount },
    () => worker()
  );

  await Promise.all(workers);

  // ========================================
  // FINAL REPORT
  // ========================================

  const sent = results.filter(
    result => result?.success === true
  ).length;

  const failed = results.filter(
    result => result?.success === false
  ).length;

  return {
    total: results.length,
    sent,
    failed,
    results
  };

}

// ==========================================
// EXPORT FUNCTIONS
// ==========================================

export {
  processEmails,
  sendWithRetry
};
