const mongoose = require("mongoose");

const inventorySuggestionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    name: {
      type: String,
      required: true,
      trim: true
    },
    category: {
      type: String,
      required: true
    },
    qtyNeeded: {
      type: Number,
      default: 1,
      min: 1
    },
    unit: {
      type: String,
      default: "pcs",
      trim: true
    },
    lastSeenAt: {
      type: Date,
      default: Date.now
    }
  },
  { timestamps: true }
);

inventorySuggestionSchema.index({ userId: 1, category: 1, name: 1 }, { unique: true });

module.exports = mongoose.model("InventorySuggestion", inventorySuggestionSchema);
