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

function buildAlertMessage(userName, items) {
  const lines = items
    .sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate))
    .map(
      (item) =>
        `- ${item.name} (${item.category}) expires on ${new Date(item.expiryDate)
          .toISOString()
          .split("T")[0]}`
    );

  return `Hi ${userName || "User"},\n\nThese items are expiring within 3 days:\n\n${lines.join(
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

async function collectExpiringItemsByUser(userId = null) {
  const today = new Date();
  const alertDate = new Date();
  alertDate.setDate(today.getDate() + 3);

  const perUserItems = new Map();

  for (const category of Object.keys(models)) {
    const Model = models[category];
    const query = {
      expiryDate: { $lte: alertDate }
    };

    if (userId) {
      query.userId = userId;
    }

    const items = await Model.find(query).select("name expiryDate userId");

    items.forEach((item) => {
      const userKey = String(item.userId);
      const list = perUserItems.get(userKey) || [];

      list.push({
        name: item.name,
        category,
        expiryDate: item.expiryDate
      });

      perUserItems.set(userKey, list);
    });
  }

  return perUserItems;
}

async function sendExpiryAlertsForUser(userId) {
  const summary = createEmptySummary();
  const perUserItems = await collectExpiringItemsByUser(userId);
  const items = perUserItems.get(String(userId)) || [];

  if (!items.length) {
    console.log(`No expiring items for user ${userId}`);
    return summary;
  }

  summary.usersWithExpiringItems = 1;

  const user = await User.findById(userId).select("name email");
  if (!user || !user.email) {
    summary.skippedUsers = 1;
    return summary;
  }

  const message = buildAlertMessage(user.name, items);
  await sendEmail(user.email, "FreshTrack Expiry Alert", message);
  summary.emailsSent = 1;
  return summary;
}

async function sendExpiryAlerts() {
  const summary = createEmptySummary();
  const perUserItems = await collectExpiringItemsByUser();

  if (!perUserItems.size) {
    console.log("No expiring items found for email alerts");
    return summary;
  }

  const userIds = [...perUserItems.keys()];
  summary.usersWithExpiringItems = userIds.length;

  const users = await User.find({ _id: { $in: userIds } }).select("name email");
  const foundUserIds = new Set(users.map((user) => String(user._id)));

  summary.skippedUsers += userIds.filter((id) => !foundUserIds.has(String(id))).length;

  for (const user of users) {
    const items = perUserItems.get(String(user._id)) || [];
    if (!items.length || !user.email) {
      summary.skippedUsers += 1;
      continue;
    }

    const message = buildAlertMessage(user.name, items);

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
      // Continue processing remaining users.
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
