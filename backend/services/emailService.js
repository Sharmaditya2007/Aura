const nodemailer = require('nodemailer');
const { AppError } = require('../middleware/errorHandler');

let cachedSmtpKey = null;
let cachedTransporter = null;

function getFromEmail() {
  return (process.env.MAIL_FROM || process.env.MAIL_USERNAME || 'cleanai2026@gmail.com').trim();
}

function getAppBaseUrl() {
  return (process.env.APP_BASE_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
}

function getSmtpTransporter() {
  const mailEnabled = process.env.MAIL_ENABLED === 'true';
  const pass = process.env.MAIL_PASSWORD;
  if (!mailEnabled || !pass) return null;

  const host = (process.env.MAIL_HOST || 'smtp.gmail.com').trim();
  const port = parseInt(process.env.MAIL_PORT || '587', 10);
  const user = (process.env.MAIL_USERNAME || 'cleanai2026@gmail.com').trim();
  const key = `${host}:${port}:${user}:${pass}`;

  if (cachedTransporter && cachedSmtpKey === key) {
    return cachedTransporter;
  }

  cachedSmtpKey = key;
  cachedTransporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    family: 4,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    auth: { user, pass }
  });

  return cachedTransporter;
}

async function sendViaBrevo(options) {
  const apiKey = (process.env.BREVO_API_KEY || '').trim();
  const fromEmail = getFromEmail();

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey
    },
    body: JSON.stringify({
      sender: { name: 'AURA Finance', email: fromEmail },
      to: [{ email: options.to, name: options.toName || options.to }],
      subject: options.subject,
      ...(options.text ? { textContent: options.text } : {}),
      ...(options.html ? { htmlContent: options.html } : {})
    }),
    signal: AbortSignal.timeout(12000)
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`Brevo API error (${response.status}): ${errBody || response.statusText}`);
  }
}

async function sendViaResend(options) {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const fromEmail = getFromEmail();

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: `AURA Finance <${fromEmail}>`,
      to: [options.to],
      subject: options.subject,
      ...(options.text ? { text: options.text } : {}),
      ...(options.html ? { html: options.html } : {})
    }),
    signal: AbortSignal.timeout(12000)
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`Resend API error (${response.status}): ${errBody || response.statusText}`);
  }
}

async function sendMailAsync(options, { throwOnError = false } = {}) {
  const brevoKey = (process.env.BREVO_API_KEY || '').trim();
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  const transporter = getSmtpTransporter();
  const fromEmail = getFromEmail();

  if (!brevoKey && !resendKey && !transporter) {
    console.log(`[DEV EMAIL MODE] To: ${options.to} | Subject: ${options.subject} | Content:\n${options.text || options.html}`);
    return { delivered: false, mode: 'dev' };
  }

  try {
    if (brevoKey) {
      await sendViaBrevo(options);
      console.log(`Email successfully dispatched via Brevo to ${options.to}`);
      return { delivered: true, mode: 'brevo' };
    }

    if (resendKey) {
      await sendViaResend(options);
      console.log(`Email successfully dispatched via Resend to ${options.to}`);
      return { delivered: true, mode: 'resend' };
    }

    await transporter.sendMail({
      from: `"AURA Finance" <${fromEmail}>`,
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html
    });
    console.log(`Email successfully dispatched via SMTP to ${options.to}`);
    return { delivered: true, mode: 'smtp' };
  } catch (error) {
    console.error(`[Email] Failed to dispatch email to ${options.to}: ${error.message}`);
    if (throwOnError) {
      const hint = !brevoKey && !resendKey
        ? ' (Render free tier blocks outbound SMTP ports 25/465/587 — set BREVO_API_KEY or RESEND_API_KEY to send over HTTPS.)'
        : '';
      throw new AppError(`Failed to send email: ${error.message}${hint}`, 502, 'Email Delivery Failed');
    }
    return { delivered: false, error: error.message };
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendEmail(to, subject, body) {
  return sendMailAsync({
    to,
    subject,
    text: body
  });
}

function sendWelcomeEmail(to, userName, opts = {}) {
  const safeName = escapeHtml(userName || 'there');
  const appUrl = getAppBaseUrl();
  const html = `<!DOCTYPE html>
<html><head><meta charset='utf-8'></head>
<body style='margin:0;padding:40px 10px;background-color:#0a0a0c;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e4e4e7;'>
<div style='max-width:540px;margin:0 auto;background-color:#121214;border:1px solid #27272a;border-radius:16px;padding:36px;box-shadow:0 20px 40px rgba(0,0,0,0.6);'>
<div style='margin-bottom:28px;'>
<span style='font-size:18px;font-weight:bold;letter-spacing:2px;color:#ffffff;'>&#8377; AURA FINANCE</span>
</div>
<h1 style='color:#ffffff;font-size:22px;font-weight:700;margin:0 0 12px 0;'>Welcome to AURA Finance</h1>
<p style='color:#a1a1aa;font-size:14px;line-height:1.6;margin:0 0 20px 0;'>Hello ${safeName},<br><br>Your account has been created and your private financial ledger is now active. You can track expenses and income, set category budgets, automate recurring transactions, and view real-time analytics.</p>
<div style='margin:28px 0;text-align:center;'>
<a href='${appUrl}/dashboard' style='display:inline-block;background-color:#ffffff;color:#000000;text-decoration:none;font-weight:700;font-size:13px;letter-spacing:0.5px;padding:12px 28px;border-radius:10px;'>Open Your Dashboard</a>
</div>
<p style='color:#71717a;font-size:12px;line-height:1.5;margin:0 0 20px 0;'>For your security, future sign-ins will send a 6-digit one-time password (OTP) to this email address.</p>
<hr style='border:none;border-top:1px solid #27272a;margin:24px 0;'>
<p style='color:#52525b;font-size:11px;margin:0;font-family:monospace;'>AURA Finance &bull; End-to-End Tenancy &bull; Bank-Grade Security</p>
</div></body></html>`;

  const plainText = `Hello ${userName || 'there'},\n\nWelcome to AURA Finance! Your account has been created and your private financial ledger is now active.\n\nVisit your dashboard: ${appUrl}/dashboard\n\nFor your security, future sign-ins will send a 6-digit OTP to your email.\n\n— The AURA Finance Team`;

  return sendMailAsync({
    to,
    toName: userName,
    subject: 'Welcome to AURA Finance — Your Account is Ready',
    text: plainText,
    html
  }, opts);
}

function sendLoginOtpEmail(to, userName, otpCode, opts = {}) {
  const safeName = escapeHtml(userName || 'there');
  const safeOtp = escapeHtml(otpCode);
  const html = `<!DOCTYPE html>
<html><head><meta charset='utf-8'></head>
<body style='margin:0;padding:40px 10px;background-color:#0a0a0c;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e4e4e7;'>
<div style='max-width:540px;margin:0 auto;background-color:#121214;border:1px solid #27272a;border-radius:16px;padding:36px;box-shadow:0 20px 40px rgba(0,0,0,0.6);'>
<div style='margin-bottom:28px;'>
<span style='font-size:18px;font-weight:bold;letter-spacing:2px;color:#ffffff;'>&#8377; AURA FINANCE</span>
</div>
<h1 style='color:#ffffff;font-size:22px;font-weight:700;margin:0 0 12px 0;'>Your Sign-In OTP Code</h1>
<p style='color:#a1a1aa;font-size:14px;line-height:1.6;margin:0 0 24px 0;'>Hello ${safeName},<br>Use the 6-digit one-time password below to complete your sign-in to AURA Finance:</p>
<div style='background:linear-gradient(135deg,#18181b,#09090b);border:1px solid #3f3f46;border-radius:12px;padding:22px;text-align:center;margin-bottom:24px;'>
<span style='font-size:36px;font-weight:900;letter-spacing:10px;color:#ffffff;font-family:monospace;'>${safeOtp}</span>
</div>
<p style='color:#71717a;font-size:12px;line-height:1.5;margin:0 0 20px 0;'>This login OTP will expire in <strong>10 minutes</strong>.<br>If you did not attempt to sign in, please secure your account by changing your password immediately.</p>
<hr style='border:none;border-top:1px solid #27272a;margin:24px 0;'>
<p style='color:#52525b;font-size:11px;margin:0;font-family:monospace;'>AURA Finance &bull; End-to-End Tenancy &bull; Bank-Grade Security</p>
</div></body></html>`;

  const plainText = `Hello ${userName || 'there'},\n\nYour AURA Finance 6-digit login OTP is: ${otpCode}\n\nThis code will expire in 10 minutes. If you did not try to sign in, please reset your password immediately.\n\n— The AURA Finance Team`;

  return sendMailAsync({
    to,
    toName: userName,
    subject: `Your AURA sign-in OTP is ${otpCode}`,
    text: plainText,
    html
  }, opts);
}

function sendRegistrationOtpEmail(to, userName, otpCode, opts = {}) {
  const safeName = escapeHtml(userName || 'there');
  const safeOtp = escapeHtml(otpCode);
  const html = `<!DOCTYPE html>
<html><head><meta charset='utf-8'></head>
<body style='margin:0;padding:40px 10px;background-color:#0a0a0c;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e4e4e7;'>
<div style='max-width:540px;margin:0 auto;background-color:#121214;border:1px solid #27272a;border-radius:16px;padding:36px;box-shadow:0 20px 40px rgba(0,0,0,0.6);'>
<div style='margin-bottom:28px;'>
<span style='font-size:18px;font-weight:bold;letter-spacing:2px;color:#ffffff;'>&#8377; AURA FINANCE</span>
</div>
<h1 style='color:#ffffff;font-size:22px;font-weight:700;margin:0 0 12px 0;'>Verify Your Email Address</h1>
<p style='color:#a1a1aa;font-size:14px;line-height:1.6;margin:0 0 24px 0;'>Hello ${safeName},<br>Welcome to AURA Finance. Enter the 6-digit security code below into your verification screen to activate your private financial ledger:</p>
<div style='background:linear-gradient(135deg,#18181b,#09090b);border:1px solid #3f3f46;border-radius:12px;padding:22px;text-align:center;margin-bottom:24px;'>
<span style='font-size:36px;font-weight:900;letter-spacing:10px;color:#ffffff;font-family:monospace;'>${safeOtp}</span>
</div>
<p style='color:#71717a;font-size:12px;line-height:1.5;margin:0 0 20px 0;'>This security verification code will expire in <strong>10 minutes</strong>.<br>If you did not initiate this registration request, you can safely ignore this email.</p>
<hr style='border:none;border-top:1px solid #27272a;margin:24px 0;'>
<p style='color:#52525b;font-size:11px;margin:0;font-family:monospace;'>AURA Finance &bull; End-to-End Tenancy &bull; Bank-Grade Security</p>
</div></body></html>`;

  const plainText = `Hello ${userName || 'there'},\n\nYour AURA Finance 6-digit verification code is: ${otpCode}\n\nThis code will expire in 10 minutes.\n\n— The AURA Finance Team`;

  return sendMailAsync({
    to,
    toName: userName,
    subject: `Your AURA verification code is ${otpCode}`,
    text: plainText,
    html
  }, opts);
}

function sendBudgetWarningEmail(to, userName, category, spent, limit, percent) {
  const subject = `AURA Alert: Budget Threshold Reached for ${category}`;
  const body = `Hello ${userName},\n\nThis is an automated notification from AURA Finance.\nYou have consumed ${percent.toFixed(1)}% of your monthly budget for '${category}'.\n\nSpent: ₹${spent}\nMonthly Limit: ₹${limit}\n\nYou can review your spending in your AURA dashboard.\n\n— The AURA Finance Team`;
  sendEmail(to, subject, body);
}

function sendBudgetExceededEmail(to, userName, category, spent, limit) {
  const subject = `AURA Alert: Budget Exceeded for ${category}`;
  const body = `Hello ${userName},\n\nUrgent Budget Alert: Your spending for '${category}' has exceeded your monthly allocation.\n\nCurrent Spent: ₹${spent}\nAllocated Limit: ₹${limit}\n\nPlease review your recent transactions in the AURA dashboard.\n\n— The AURA Finance Team`;
  sendEmail(to, subject, body);
}

function sendPasswordResetEmail(to, userName, resetLink) {
  const subject = 'AURA Finance: Password Reset Request';
  const body = `Hello ${userName},\n\nWe received a request to reset your AURA Finance account password.\nClick the link below to set a new password:\n\n${resetLink}\n\nThis link will expire in 1 hour. If you did not make this request, you can safely ignore this email.\n\n— The AURA Finance Team`;
  sendEmail(to, subject, body);
}

module.exports = {
  sendEmail,
  sendWelcomeEmail,
  sendLoginOtpEmail,
  sendRegistrationOtpEmail,
  sendBudgetWarningEmail,
  sendBudgetExceededEmail,
  sendPasswordResetEmail
};
