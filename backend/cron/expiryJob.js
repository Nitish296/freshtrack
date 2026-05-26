const cron = require("node-cron");
const sendEmail = require("../utils/sendEmail");
const User = require("../models/user");
const Vegetable = require("../models/vegetable");
const Grain = require("../models/grain");
const Pulse = require("../models/pulse");
const Medicine = require("../models/medicine");
const PackedFood = require("../models/packedFood");

const models = {
  vegetables: Vegetable,
  grains: Grain,
  pulses: Pulse,
  medicines: Medicine,
  packed: PackedFood
};

let jobStarted = false;

function buildAlertMessage(userName, items, alertDays) {
  const lines = items
    .sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate))
    .map(
      (item) =>
        `- ${item.name} (${item.category}) expires on ${new Date(item.expiryDate)
          .toISOString()
          .split("T")[0]}`
    );

  return `Hi ${userName || "User"},\n\nThese items are expiring within ${alertDays} days:\n\n${lines.join(
    "\n"
  )}\n\nPlease use or restock them.\n\n- FreshTrack`;
}

function createEmptySummary() {
  return {
    usersWithExpiringItems: 0,
    emailsSent: 0,
    skippedUsers: 0,
    failedEmails: 0,
    errors: []
  };
}

async function collectExpiringItemsForUser(userId, alertDays) {
  const today = new Date();
  const alertDate = new Date();
  alertDate.setDate(today.getDate() + alertDays);

  const itemsList = [];

  for (const category of Object.keys(models)) {
    const Model = models[category];
    const items = await Model.find({
      userId,
      qty: { $gt: 0 },
      expiryDate: { $lte: alertDate }
    }).select("name expiryDate");

    items.forEach((item) => {
      itemsList.push({
        name: item.name,
        category,
        expiryDate: item.expiryDate
      });
    });
  }

  return itemsList;
}

async function sendExpiryAlertsForUser(userId) {
  const summary = createEmptySummary();
  const user = await User.findById(userId).select("name email expiryAlertDays");
  if (!user || !user.email) {
    summary.skippedUsers = 1;
    return summary;
  }

  const alertDays = user.expiryAlertDays || 3;
  const items = await collectExpiringItemsForUser(userId, alertDays);

  if (!items.length) {
    console.log(`No expiring items for user ${userId}`);
    return summary;
  }

  summary.usersWithExpiringItems = 1;

  const message = buildAlertMessage(user.name, items, alertDays);
  await sendEmail(user.email, "FreshTrack Expiry Alert", message);
  summary.emailsSent = 1;
  return summary;
}

async function sendExpiryAlerts() {
  const summary = createEmptySummary();
  const users = await User.find({}).select("name email expiryAlertDays");

  for (const user of users) {
    if (!user.email) {
      summary.skippedUsers += 1;
      continue;
    }

    const alertDays = user.expiryAlertDays || 3;
    const items = await collectExpiringItemsForUser(user._id, alertDays);

    if (!items.length) {
      continue;
    }

    summary.usersWithExpiringItems += 1;
    const message = buildAlertMessage(user.name, items, alertDays);

    try {
      await sendEmail(user.email, "FreshTrack Expiry Alert", message);
      summary.emailsSent += 1;
    } catch (error) {
      summary.failedEmails += 1;
      summary.errors.push({
        userId: String(user._id),
        email: user.email,
        message: error.message
      });
      console.error(`Expiry email failed for user ${user._id}:`, error.message);
    }
  }

  console.log(
    `Expiry alerts complete: ${summary.emailsSent} sent, ${summary.failedEmails} failed, ${summary.skippedUsers} skipped`
  );
  return summary;
}

function startExpiryCron() {
  if (jobStarted) return;

  const schedule = process.env.EXPIRY_CRON_SCHEDULE || "0 9 * * *";
  const timezone = process.env.EXPIRY_CRON_TZ;
  const options = timezone ? { timezone } : undefined;

  cron.schedule(
    schedule,
    async () => {
      console.log("Running scheduled expiry alert job...");
      try {
        await sendExpiryAlerts();
      } catch (error) {
        console.error("Expiry alert job failed:", error.message);
      }
    },
    options
  );

  jobStarted = true;
  console.log(
    `Expiry alert cron job started (schedule: ${schedule}${timezone ? `, tz: ${timezone}` : ""})`
  );
}

module.exports = {
  sendExpiryAlerts,
  sendExpiryAlertsForUser,
  startExpiryCron
};
