const nodemailer = require("nodemailer");

const EMAIL_PATTERN = /^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/;
const NAMED_ADDRESS_PATTERN = /^[^<>]+<[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+>$/;

let cachedTransporter = null;
let transporterSignature = "";
let verifiedSignature = "";

function readBool(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

function readNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function stripQuotes(value) {
  return (value || "").trim().replace(/^['"]|['"]$/g, "");
}

function normalizeEmail(value) {
  const raw = stripQuotes(value).toLowerCase();
  return EMAIL_PATTERN.test(raw) ? raw : "";
}

function normalizeAddress(value, defaultName = "FreshTrack") {
  const raw = stripQuotes(value);
  if (!raw) return "";
  if (NAMED_ADDRESS_PATTERN.test(raw)) return raw;
  if (EMAIL_PATTERN.test(raw)) return `${defaultName} <${raw}>`;
  return "";
}

function maskEmail(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return "invalid-email";

  const [name, domain] = normalized.split("@");
  const visible = name.length <= 2 ? name[0] || "*" : `${name[0]}***${name[name.length - 1]}`;
  return `${visible}@${domain}`;
}

function hasSmtpConfig() {
  return Boolean(normalizeEmail(process.env.EMAIL_USER) && stripQuotes(process.env.EMAIL_PASS));
}

function hasResendConfig() {
  return Boolean(process.env.RESEND_API_KEY && normalizeAddress(process.env.RESEND_FROM || process.env.EMAIL_USER));
}

function getSmtpConfig() {
  const host = stripQuotes(process.env.EMAIL_SMTP_HOST) || "smtp.gmail.com";
  const port = readNumber(process.env.EMAIL_SMTP_PORT, 465);
  const secure = process.env.EMAIL_SMTP_SECURE === undefined ? port === 465 : readBool(process.env.EMAIL_SMTP_SECURE, true);
  const user = normalizeEmail(process.env.EMAIL_USER);
  const pass = stripQuotes(process.env.EMAIL_PASS);

  return {
    host,
    port,
    secure,
    user,
    pass,
    from: normalizeAddress(process.env.EMAIL_FROM || process.env.EMAIL_USER),
    connectionTimeout: readNumber(process.env.EMAIL_CONNECTION_TIMEOUT_MS, 30000),
    greetingTimeout: readNumber(process.env.EMAIL_GREETING_TIMEOUT_MS, 30000),
    socketTimeout: readNumber(process.env.EMAIL_SOCKET_TIMEOUT_MS, 30000)
  };
}

function getSmtpSignature(config) {
  return [config.host, config.port, config.secure, config.user].join("|");
}

function buildSmtpTransporter() {
  const config = getSmtpConfig();
  if (!config.user || !config.pass) {
    throw new Error("SMTP is not configured: set EMAIL_USER and EMAIL_PASS");
  }

  const signature = getSmtpSignature(config);
  if (cachedTransporter && transporterSignature === signature) {
    return { transporter: cachedTransporter, config, signature };
  }

  cachedTransporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    connectionTimeout: config.connectionTimeout,
    greetingTimeout: config.greetingTimeout,
    socketTimeout: config.socketTimeout,
    auth: {
      user: config.user,
      pass: config.pass
    },
    tls: {
      rejectUnauthorized: readBool(process.env.EMAIL_TLS_REJECT_UNAUTHORIZED, true)
    }
  });
  transporterSignature = signature;
  verifiedSignature = "";

  return { transporter: cachedTransporter, config, signature };
}

function shouldRetry(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "").toLowerCase();

  return (
    ["ETIMEDOUT", "ECONNECTION", "ESOCKET", "ECONNRESET", "EAI_AGAIN"].includes(code) ||
    message.includes("timeout") ||
    message.includes("temporarily") ||
    message.includes("connection")
  );
}

function safeError(error) {
  const code = error?.code ? `${error.code}: ` : "";
  const message = error?.message || "Unknown email error";
  const password = stripQuotes(process.env.EMAIL_PASS);
  const safeMessage = password ? `${code}${message}`.replaceAll(password, "[hidden]") : `${code}${message}`;
  return safeMessage;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRetry(task, provider) {
  const attempts = readNumber(process.env.EMAIL_RETRY_ATTEMPTS, 2);
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await task(attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !shouldRetry(error)) break;

      const waitMs = readNumber(process.env.EMAIL_RETRY_DELAY_MS, 1200) * attempt;
      console.warn(`${provider} email attempt ${attempt} failed, retrying in ${waitMs}ms: ${safeError(error)}`);
      await delay(waitMs);
    }
  }

  throw lastError;
}

async function sendWithResend(to, subject, text) {
  const apiKey = stripQuotes(process.env.RESEND_API_KEY);
  const from = normalizeAddress(process.env.RESEND_FROM || process.env.EMAIL_USER);

  if (!apiKey || !from) {
    throw new Error("Resend is not configured: set RESEND_API_KEY and RESEND_FROM");
  }

  return withRetry(async () => {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        text
      })
    });

    if (!response.ok) {
      const payload = await response.text();
      const error = new Error(`Resend failed with HTTP ${response.status}: ${payload}`);
      error.code = `HTTP_${response.status}`;
      throw error;
    }

    return { provider: "resend" };
  }, "Resend");
}

async function verifySmtpTransporter(transporter, signature) {
  if (verifiedSignature === signature || readBool(process.env.EMAIL_SKIP_SMTP_VERIFY, false)) return;
  await transporter.verify();
  verifiedSignature = signature;
}

async function sendWithSmtp(to, subject, text) {
  const { transporter, config, signature } = buildSmtpTransporter();
  const from = config.from || normalizeAddress(config.user);

  return withRetry(async () => {
    await verifySmtpTransporter(transporter, signature);
    const info = await transporter.sendMail({
      from,
      to,
      subject,
      text
    });

    return { provider: "smtp", messageId: info?.messageId };
  }, "SMTP");
}

async function sendEmail(to, subject, text) {
  const recipient = normalizeEmail(to);
  if (!recipient) {
    throw new Error("Invalid recipient email address");
  }

  const cleanedSubject = stripQuotes(subject);
  if (!cleanedSubject) {
    throw new Error("Email subject is required");
  }

  const body = String(text || "").trim();
  if (!body) {
    throw new Error("Email body is required");
  }

  const resendEnabled = hasResendConfig();
  const smtpEnabled = hasSmtpConfig();
  const errors = [];

  if (!resendEnabled && !smtpEnabled) {
    throw new Error("Email delivery is not configured. Set RESEND_API_KEY/RESEND_FROM or EMAIL_USER/EMAIL_PASS.");
  }

  if (resendEnabled) {
    try {
      const result = await sendWithResend(recipient, cleanedSubject, body);
      console.log(`Email sent to ${maskEmail(recipient)} via Resend`);
      return result;
    } catch (error) {
      errors.push(`Resend: ${safeError(error)}`);
      console.error(`Resend email failed for ${maskEmail(recipient)}:`, safeError(error));
    }
  }

  if (smtpEnabled) {
    try {
      const result = await sendWithSmtp(recipient, cleanedSubject, body);
      console.log(`Email sent to ${maskEmail(recipient)} via SMTP`);
      return result;
    } catch (error) {
      errors.push(`SMTP: ${safeError(error)}`);
      console.error(`SMTP email failed for ${maskEmail(recipient)}:`, safeError(error));
    }
  }

  throw new Error(`Email delivery failed. ${errors.join(" | ")}`);
}

sendEmail.getEmailStatus = function getEmailStatus() {
  const smtp = getSmtpConfig();
  return {
    resendConfigured: hasResendConfig(),
    smtpConfigured: hasSmtpConfig(),
    smtpHost: smtp.host,
    smtpPort: smtp.port,
    smtpSecure: smtp.secure,
    smtpUser: smtp.user ? maskEmail(smtp.user) : null,
    from: smtp.from || null,
    retryAttempts: readNumber(process.env.EMAIL_RETRY_ATTEMPTS, 2)
  };
};

sendEmail.verifyEmailTransport = async function verifyEmailTransport() {
  if (hasResendConfig()) {
    return { provider: "resend", configured: true };
  }

  const { transporter, signature } = buildSmtpTransporter();
  await verifySmtpTransporter(transporter, signature);
  return { provider: "smtp", configured: true };
};

module.exports = sendEmail;
