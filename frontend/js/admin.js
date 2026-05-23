document.addEventListener("DOMContentLoaded", async () => {
  if (!APP.requireAdmin()) return;

  const logoutBtn = document.getElementById("logoutBtn");
  const sendTestEmailBtn = document.getElementById("sendTestEmailBtn");
  const verifyEmailBtn = document.getElementById("verifyEmailBtn");
  const triggerExpiryAlertsBtn = document.getElementById("triggerExpiryAlertsBtn");
  const refreshEmailStatusBtn = document.getElementById("refreshEmailStatusBtn");

  logoutBtn?.addEventListener("click", logout);
  sendTestEmailBtn?.addEventListener("click", sendTestEmail);
  verifyEmailBtn?.addEventListener("click", verifyEmailSetup);
  triggerExpiryAlertsBtn?.addEventListener("click", triggerExpiryAlerts);
  refreshEmailStatusBtn?.addEventListener("click", loadEmailStatus);

  await loadAnalytics();
  await loadEmailStatus();
});

async function loadAnalytics() {
  try {
    const data = await APP.apiFetch("/admin/analytics");

    document.getElementById("totalItems").textContent = data.totalItems;
    document.getElementById("expiringSoon").textContent = data.expiringSoon;
    document.getElementById("totalValue").textContent = Number(data.totalValue || 0).toFixed(2);
    renderWasteReduction(data.wasteReduction || {});

    const tbody = document.getElementById("categoryTable");
    tbody.innerHTML = "";

    Object.keys(data.categoryStats || {}).forEach((key) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${key}</td>
        <td>${data.categoryStats[key]}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    alert(err.message);
  } 
}

function renderWasteReduction(waste) {
  const savedQty = Number(waste.savedQty || 0);
  const wastedQty = Number(waste.wastedQty || 0);
  const atRiskQty = Number(waste.atRiskQty || 0);
  const usedAfterExpiryQty = Number(waste.usedAfterExpiryQty || 0);
  const savedValue = Number(waste.savedValue || 0);
  const wastedValue = Number(waste.wastedValue || 0);
  const wasteAvoidedPercent = Math.max(0, Math.min(100, Number(waste.wasteAvoidedPercent || 0)));

  document.getElementById("savedQty").textContent = savedQty.toFixed(2);
  document.getElementById("wastedQty").textContent = wastedQty.toFixed(2);
  document.getElementById("atRiskQty").textContent = atRiskQty.toFixed(2);
  document.getElementById("usedAfterExpiryQty").textContent = usedAfterExpiryQty.toFixed(2);
  document.getElementById("savedValue").textContent = savedValue.toFixed(2);
  document.getElementById("wastedValue").textContent = wastedValue.toFixed(2);
  document.getElementById("wasteAvoidedPercent").textContent = `${wasteAvoidedPercent.toFixed(1)}%`;
  document.getElementById("wasteProgressFill").style.width = `${wasteAvoidedPercent}%`;
}

function renderEmailStatus(status) {
  const grid = document.getElementById("emailStatusGrid");
  if (!grid) return;

  const rows = [
    ["Resend", status.resendConfigured ? "Configured" : "Not configured"],
    ["SMTP", status.smtpConfigured ? "Configured" : "Not configured"],
    ["SMTP Host", status.smtpHost || "-"],
    ["SMTP Port", `${status.smtpPort || "-"}`],
    ["Secure", status.smtpSecure ? "Yes" : "No"],
    ["From", status.from || status.smtpUser || "-"],
    ["Retries", `${status.retryAttempts || 0}`]
  ];

  grid.innerHTML = rows
    .map(
      ([label, value]) => `
        <div class="email-status-item">
          <span>${label}</span>
          <strong>${value}</strong>
        </div>
      `
    )
    .join("");
}

function setEmailStatusMessage(message) {
  const status = document.getElementById("emailStatusMessage");
  if (status) status.textContent = message;
}

async function loadEmailStatus() {
  try {
    const data = await APP.apiFetch("/admin/email-status");
    renderEmailStatus(data);
    setEmailStatusMessage("Email status loaded.");
  } catch (err) {
    setEmailStatusMessage(err.message || "Failed to load email status.");
  }
}

async function sendTestEmail() {
  try {
    setEmailStatusMessage("Sending test email...");
    const data = await APP.apiFetch("/admin/test-email", { method: "POST" });
    if (data.emailStatus) renderEmailStatus(data.emailStatus);
    setEmailStatusMessage(`${data.message}${data.provider ? ` via ${data.provider}` : ""}.`);
    alert(`${data.message}${data.provider ? ` via ${data.provider}` : ""}.`);
  } catch (err) {
    if (err.emailStatus) renderEmailStatus(err.emailStatus);
    setEmailStatusMessage(err.message || "Test email failed.");
    alert(err.message);
  }
}

async function verifyEmailSetup() {
  try {
    setEmailStatusMessage("Verifying email setup...");
    const data = await APP.apiFetch("/admin/verify-email", { method: "POST" });
    if (data.emailStatus) renderEmailStatus(data.emailStatus);
    setEmailStatusMessage(data.message);
    alert(data.message);
  } catch (err) {
    if (err.emailStatus) renderEmailStatus(err.emailStatus);
    setEmailStatusMessage(err.message || "Email verification failed.");
    alert(err.message);
  }
}

async function triggerExpiryAlerts() {
  try {
    setEmailStatusMessage("Triggering expiry alerts...");
    const data = await APP.apiFetch("/admin/trigger-expiry-alerts", { method: "POST" });
    const summary = data.summary;
    const details = summary
      ? ` Sent: ${summary.emailsSent}, failed: ${summary.failedEmails}, skipped: ${summary.skippedUsers}.`
      : "";
    setEmailStatusMessage(`${data.message}.${details}`);
    alert(`${data.message}.${details}`);
  } catch (err) {
    setEmailStatusMessage(err.message || "Expiry alert trigger failed.");
    alert(err.message);
  }
}

function logout() {
  APP.clearSession();
  window.location.href = "login.html";
}

window.logout = logout;
window.sendTestEmail = sendTestEmail;
window.verifyEmailSetup = verifyEmailSetup;
window.triggerExpiryAlerts = triggerExpiryAlerts;
