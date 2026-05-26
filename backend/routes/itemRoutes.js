const express = require("express");
const auth = require("../middleware/authMiddleware");
const upload = require("../middleware/upload");
const User = require("../models/user");

const InventorySuggestion = require("../models/InventorySuggestion");
const ShoppingItem = require("../models/ShoppingItem");
const Vegetable = require("../models/vegetable");
const Grain = require("../models/grain");
const Pulse = require("../models/pulse");
const Medicine = require("../models/medicine");
const PackedFood = require("../models/packedFood");

const router = express.Router();

const modelMap = {
  vegetables: Vegetable,
  grains: Grain,
  pulses: Pulse,
  medicines: Medicine,
  packed: PackedFood
};

function normalizeCategory(category) {
  const value = (category || "").trim().toLowerCase();
  const aliases = {
    vegetable: "vegetables",
    grain: "grains",
    pulse: "pulses",
    medicine: "medicines",
    packedfood: "packed",
    "packed food": "packed"
  };

  return aliases[value] || value;
}

function getModel(category) {
  return modelMap[normalizeCategory(category)] || null;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function exactNameRegex(name) {
  return new RegExp(`^${escapeRegex((name || "").trim())}$`, "i");
}

async function inventoryHasItem(userId, category, name) {
  const Model = getModel(category);
  if (!Model) return false;

  const existingInventoryItem = await Model.findOne({
    userId,
    name: exactNameRegex(name),
    qty: { $gt: 0 }
  }).select("_id");

  return Boolean(existingInventoryItem);
}

async function removeShoppingItemsIfInInventory(userId, category, name) {
  const isInInventory = await inventoryHasItem(userId, category, name);
  if (!isInInventory) return;

  await ShoppingItem.deleteMany({
    userId,
    category,
    name: exactNameRegex(name)
  });
}

function normalizeUnit(unit) {
  return (unit || "pcs").toString().trim() || "pcs";
}

function normalizeShoppingQty(value) {
  const qty = value === undefined || value === "" ? 1 : Number(value);
  return Number.isFinite(qty) && qty >= 1 ? qty : null;
}

async function rememberInventorySuggestion(userId, category, item) {
  if (!item?.name) return;

  const qtyNeeded = normalizeShoppingQty(item.qty) || 1;

  await InventorySuggestion.findOneAndUpdate(
    {
      userId,
      category,
      name: exactNameRegex(item.name)
    },
    {
      $set: {
        userId,
        category,
        name: item.name.trim(),
        qtyNeeded,
        unit: normalizeUnit(item.unit),
        lastSeenAt: new Date()
      }
    },
    { upsert: true, new: true }
  );
}

async function removeInventoryItemAtZero(Model, userId, category, item) {
  await rememberInventorySuggestion(userId, category, item);
  await Model.deleteOne({ _id: item._id, userId });
}

async function cleanupZeroQuantityItems(Model, userId, category) {
  const zeroItems = await Model.find({ userId, qty: { $lte: 0 } });

  for (const item of zeroItems) {
    await removeInventoryItemAtZero(Model, userId, category, item);
  }

  return zeroItems.length;
}

function buildItemPayload(req) {
  const qty = Number(req.body.qty);
  const price = req.body.price === undefined || req.body.price === "" ? 0 : Number(req.body.price);

  return {
    name: (req.body.name || "").trim(),
    qty,
    unit: req.body.unit,
    expiryDate: req.body.expiryDate,
    price,
    image: req.file ? req.file.filename : undefined
  };
}

function getSortConfig(sortBy, sortOrder) {
  const allowedSorts = new Set(["name", "qty", "price", "expiryDate", "createdAt"]);
  const field = allowedSorts.has(sortBy) ? sortBy : "expiryDate";
  const order = sortOrder === "desc" ? -1 : 1;

  return { [field]: order };
}

/* DASHBOARD EXPIRY ALERTS */
router.get("/alerts/expiring", auth, async (req, res) => {
  try {
    const user = await User.findById(req.userId).select("expiryAlertDays");
    const alertDays = user && user.expiryAlertDays ? user.expiryAlertDays : 3;
    const today = new Date();
    const alertDate = new Date();
    alertDate.setDate(today.getDate() + alertDays);

    // Query by keys
    let alerts = [];

    for (const key of Object.keys(modelMap)) {
      const Model = modelMap[key];
      const items = await Model.find({
        userId: req.userId,
        qty: { $gt: 0 },
        expiryDate: { $lte: alertDate }
      }).sort({ expiryDate: 1 });

      const itemsWithCategory = items.map(item => {
        const obj = item.toObject();
        obj.category = key;
        return obj;
      });

      alerts = alerts.concat(itemsWithCategory);
    }

    res.json(alerts);
  } catch (err) {
    res.status(500).json({ message: "Failed to load alerts" });
  }
});

/* GET SHOPPING LIST */
router.get("/shopping/list", auth, async (req, res) => {
  try {
    const list = await ShoppingItem.find({ userId: req.userId }).sort({ createdAt: -1 });
    const visibleList = [];

    for (const item of list) {
      const isInInventory = await inventoryHasItem(req.userId, item.category, item.name);
      if (isInInventory) {
        await ShoppingItem.deleteOne({ _id: item._id, userId: req.userId });
        continue;
      }

      visibleList.push(item);
    }

    res.json(visibleList);
  } catch (err) {
    res.status(500).json({ message: "Failed to load shopping list" });
  }
});

/* GET SHOPPING SUGGESTIONS FROM PREVIOUS INVENTORY ITEMS */
router.get("/shopping/suggestions", auth, async (req, res) => {
  try {
    const suggestions = await InventorySuggestion.find({ userId: req.userId })
      .sort({ lastSeenAt: -1, updatedAt: -1 })
      .limit(30);

    const visibleSuggestions = [];

    for (const suggestion of suggestions) {
      const isInInventory = await inventoryHasItem(req.userId, suggestion.category, suggestion.name);
      if (isInInventory) continue;

      const alreadyInShopping = await ShoppingItem.findOne({
        userId: req.userId,
        category: suggestion.category,
        name: exactNameRegex(suggestion.name)
      }).select("_id");

      if (!alreadyInShopping) visibleSuggestions.push(suggestion);
    }

    res.json(visibleSuggestions);
  } catch (err) {
    res.status(500).json({ message: "Failed to load shopping suggestions" });
  }
});

/* ADD SHOPPING ITEM */
router.post("/shopping", auth, async (req, res) => {
  try {
    const name = (req.body.name || "").trim();
    const category = normalizeCategory(req.body.category);
    const qtyNeeded = normalizeShoppingQty(req.body.qtyNeeded);
    const unit = normalizeUnit(req.body.unit);

    if (!name || !getModel(category)) {
      return res
        .status(400)
        .json({ message: "Invalid category. Use vegetables, grains, pulses, medicines, or packed" });
    }

    if (!qtyNeeded) {
      return res.status(400).json({ message: "qtyNeeded must be at least 1" });
    }

    const inInventory = await inventoryHasItem(req.userId, category, name);
    if (inInventory) {
      return res.status(409).json({ message: "Item already exists in inventory" });
    }

    const existing = await ShoppingItem.findOne({
      userId: req.userId,
      category,
      name: exactNameRegex(name)
    });

    if (existing) {
      existing.qtyNeeded += qtyNeeded;
      existing.unit = unit;
      await existing.save();
      return res.json({ message: "Shopping item updated", item: existing });
    }

    const item = await ShoppingItem.create({
      userId: req.userId,
      name,
      category,
      qtyNeeded,
      unit
    });

    res.json({ message: "Added to shopping list", item });
  } catch (err) {
    res.status(500).json({ message: "Failed to add shopping item" });
  }
});

/* EDIT SHOPPING ITEM */
router.put("/shopping/:id", auth, async (req, res) => {
  try {
    const qtyNeeded = normalizeShoppingQty(req.body.qtyNeeded);
    const unit = normalizeUnit(req.body.unit);

    if (!qtyNeeded) {
      return res.status(400).json({ message: "qtyNeeded must be at least 1" });
    }

    const item = await ShoppingItem.findOneAndUpdate(
      { _id: req.params.id, userId: req.userId },
      { $set: { qtyNeeded, unit } },
      { new: true }
    );

    if (!item) return res.status(404).json({ message: "Shopping item not found" });
    res.json({ message: "Shopping item updated", item });
  } catch (err) {
    res.status(500).json({ message: "Failed to update shopping item" });
  }
});

/* REMOVE SHOPPING ITEM */
router.delete("/shopping/:id", auth, async (req, res) => {
  try {
    await ShoppingItem.findOneAndDelete({ _id: req.params.id, userId: req.userId });
    res.json({ message: "Removed from shopping list" });
  } catch (err) {
    res.status(500).json({ message: "Failed to remove item" });
  }
});

/* BUY SHOPPING ITEM (ADD TO INVENTORY AND DELETE FROM SHOPPING LIST) */
router.post("/shopping/:id/buy", auth, async (req, res) => {
  try {
    const shoppingItem = await ShoppingItem.findOne({
      _id: req.params.id,
      userId: req.userId
    });

    if (!shoppingItem) {
      return res.status(404).json({ message: "Shopping item not found" });
    }

    const category = normalizeCategory(shoppingItem.category);
    const Model = getModel(category);
    if (!Model) {
      return res.status(400).json({ message: "Invalid category for shopping item" });
    }

    const qty = Number(req.body.qty !== undefined ? req.body.qty : shoppingItem.qtyNeeded);
    const unit = normalizeUnit(req.body.unit !== undefined ? req.body.unit : shoppingItem.unit);
    const price = Number(req.body.price !== undefined ? req.body.price : 0) || 0;

    let expiryDate = req.body.expiryDate;
    if (!expiryDate) {
      const date = new Date();
      if (category === "vegetables") {
        date.setDate(date.getDate() + 7);
      } else if (category === "medicines") {
        date.setDate(date.getDate() + 365);
      } else if (category === "grains" || category === "pulses") {
        date.setDate(date.getDate() + 180);
      } else {
        date.setDate(date.getDate() + 30);
      }
      expiryDate = date.toISOString().split("T")[0];
    }

    // Create the inventory item
    const inventoryItem = await Model.create({
      userId: req.userId,
      name: shoppingItem.name,
      qty,
      unit,
      price,
      expiryDate
    });

    // Delete the shopping item
    await ShoppingItem.deleteOne({ _id: shoppingItem._id, userId: req.userId });

    // Remember the suggestion
    await rememberInventorySuggestion(req.userId, category, inventoryItem);

    res.json({
      message: "Bought successfully! Item added to inventory.",
      item: inventoryItem
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to buy shopping item" });
  }
});


/* GET ITEMS BY CATEGORY */
router.get("/:category", auth, async (req, res) => {
  try {
    const category = normalizeCategory(req.params.category);
    const Model = getModel(category);
    if (!Model) {
      return res
        .status(400)
        .json({ message: "Invalid category. Use vegetables, grains, pulses, medicines, or packed" });
    }

    await cleanupZeroQuantityItems(Model, req.userId, category);

    const { q, expiryFilter = "all", sortBy = "expiryDate", sortOrder = "asc" } = req.query;

    const query = { userId: req.userId, qty: { $gt: 0 } };

    if (q) {
      query.name = { $regex: q.trim(), $options: "i" };
    }

    const user = await User.findById(req.userId).select("expiryAlertDays");
    const alertDays = user && user.expiryAlertDays ? user.expiryAlertDays : 3;
    const today = new Date();
    const alertDate = new Date();
    alertDate.setDate(today.getDate() + alertDays);

    if (expiryFilter === "soon") {
      query.expiryDate = { $gte: today, $lte: alertDate };
    } else if (expiryFilter === "expired") {
      query.expiryDate = { $lt: today };
    }

    const items = await Model.find(query).sort(getSortConfig(sortBy, sortOrder));
    res.json(items);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch items" });
  }
});

/* ADD ITEM (WITH OPTIONAL IMAGE) */
router.post("/:category", auth, upload.single("image"), async (req, res) => {
  try {
    const category = normalizeCategory(req.params.category);
    const Model = getModel(category);
    if (!Model) {
      return res
        .status(400)
        .json({ message: "Invalid category. Use vegetables, grains, pulses, medicines, or packed" });
    }

    const payload = buildItemPayload(req);

    if (!payload.name || !payload.expiryDate || Number.isNaN(payload.qty) || payload.qty < 0) {
      return res.status(400).json({ message: "Please provide valid name, quantity and expiry date" });
    }

    if (Number.isNaN(payload.price) || payload.price < 0) {
      return res.status(400).json({ message: "Price must be a valid number" });
    }

    const item = await Model.create({
      userId: req.userId,
      ...payload
    });

    await rememberInventorySuggestion(req.userId, category, item);
    await removeShoppingItemsIfInInventory(req.userId, category, payload.name);

    res.json({ message: "Item added successfully", item });
  } catch (err) {
    res.status(500).json({ message: "Failed to add item" });
  }
});

/* USE ITEM QTY */
router.put("/:category/:id", auth, async (req, res) => {
  try {
    const category = normalizeCategory(req.params.category);
    const Model = getModel(category);
    if (!Model) {
      return res
        .status(400)
        .json({ message: "Invalid category. Use vegetables, grains, pulses, medicines, or packed" });
    }

    const usedQty = Number(req.body.usedQty);
    if (Number.isNaN(usedQty) || usedQty <= 0) {
      return res.status(400).json({ message: "Used quantity must be greater than 0" });
    }

    const item = await Model.findOne({ _id: req.params.id, userId: req.userId });
    if (!item) return res.status(404).json({ message: "Item not found" });

    if (item.qty < usedQty) {
      return res.status(400).json({ message: "Not enough quantity available" });
    }

    const usedOnOrBeforeExpiry = new Date() <= new Date(item.expiryDate);
    item.qty -= usedQty;
    if (usedOnOrBeforeExpiry) {
      item.savedQty = (item.savedQty || 0) + usedQty;
    } else {
      item.usedAfterExpiryQty = (item.usedAfterExpiryQty || 0) + usedQty;
    }

    if (item.qty <= 0) {
      await removeInventoryItemAtZero(Model, req.userId, category, item);
      return res.json({
        message: "Quantity reached zero. Item removed from inventory and saved as a shopping suggestion.",
        removed: true,
        suggestion: {
          name: item.name,
          category,
          qtyNeeded: normalizeShoppingQty(usedQty) || 1,
          unit: normalizeUnit(item.unit)
        }
      });
    }

    await rememberInventorySuggestion(req.userId, category, item);
    await removeShoppingItemsIfInInventory(req.userId, category, item.name);
    await item.save();
    res.json({ message: "Quantity updated", item });
  } catch (err) {
    res.status(500).json({ message: "Failed to update quantity" });
  }
});

/* EDIT ITEM */
router.put("/:category/edit/:id", auth, async (req, res) => {
  try {
    const category = normalizeCategory(req.params.category);
    const Model = getModel(category);
    if (!Model) {
      return res
        .status(400)
        .json({ message: "Invalid category. Use vegetables, grains, pulses, medicines, or packed" });
    }

    const qty = Number(req.body.qty);
    const price = req.body.price === undefined || req.body.price === "" ? undefined : Number(req.body.price);
    const expiryDate = req.body.expiryDate;

    if (Number.isNaN(qty) || qty < 0) {
      return res.status(400).json({ message: "Quantity cannot be negative" });
    }

    if (price !== undefined && (Number.isNaN(price) || price < 0)) {
      return res.status(400).json({ message: "Price cannot be negative" });
    }

    const item = await Model.findOne({ _id: req.params.id, userId: req.userId });
    if (!item) return res.status(404).json({ message: "Item not found" });

    item.qty = qty;
    if (price !== undefined) item.price = price;
    if (expiryDate) item.expiryDate = expiryDate;

    if (item.qty <= 0) {
      await removeInventoryItemAtZero(Model, req.userId, category, item);
      return res.json({
        message: "Quantity is zero. Item removed from inventory and saved as a shopping suggestion.",
        removed: true,
        suggestion: {
          name: item.name,
          category,
          qtyNeeded: 1,
          unit: normalizeUnit(item.unit)
        }
      });
    }

    await rememberInventorySuggestion(req.userId, category, item);
    await removeShoppingItemsIfInInventory(req.userId, category, item.name);
    await item.save();
    res.json({ message: "Item updated successfully", item });
  } catch (err) {
    res.status(500).json({ message: "Failed to update item" });
  }
});

/* DELETE ITEM */
router.delete("/:category/:id", auth, async (req, res) => {
  try {
    const category = normalizeCategory(req.params.category);
    const Model = getModel(category);
    if (!Model) {
      return res
        .status(400)
        .json({ message: "Invalid category. Use vegetables, grains, pulses, medicines, or packed" });
    }

    const item = await Model.findOne({ _id: req.params.id, userId: req.userId });
    if (!item) return res.status(404).json({ message: "Item not found" });

    await rememberInventorySuggestion(req.userId, category, item);
    await Model.deleteOne({ _id: item._id, userId: req.userId });
    res.json({ message: "Item deleted successfully" });
  } catch (err) {
    res.status(500).json({ message: "Failed to delete item" });
  }
});

module.exports = router;
