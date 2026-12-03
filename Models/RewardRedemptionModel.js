const mongoose = require("mongoose");

const rewardRedemptionSchemaRules = {

    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: [true, "User is required"],
        index: true
    },

    rewardId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Reward",
        required: [true, "Reward is required"],
        index: true
    },

    // Snapshot of reward information at redemption time.

    rewardTitle: {
        type: String,
        required: [true, "Reward title is required"],
        trim: true
    },

    pointsSpent: {
        type: Number,
        required: [true, "Points spent must be at least 1"],
        min: [1, "Points spent must be at least 1"],
        validate: {
            validator: Number.isInteger,
            message: "Points spent must be an integer"
        }
    },

    voucherValue: {
        type: Number,
        required: [true, "Voucher value is required"],
        min: [0, "Voucher value cannot be negative"]
    },

    voucherProvider: {
        type: String,
        required: [true, "Voucher provider is required"],
        trim: true
    },

    // Voucher code must not be exposed to the frontend.

    voucherCode: {
        type: String,
        trim: true,
        default: null,
        select: false
    },

    // Registered email address at the time of redemption.

    deliveryEmail: {
        type: String,
        required: [true, "Delivery email is required"],
        trim: true,
        lowercase: true,
        immutable: true,
        match: [
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
            "Invalid delivery email address"
        ]
    },

    // Actual reward fulfilment status.

    status: {
        type: String,
        enum: {
            values: ["pending", "completed", "cancelled"],
            message: "Invalid redemption status"
        },
        default: "pending"
    },

    // Tracks the redemption request email sent to the owner.

    ownerEmailStatus: {
        type: String,
        enum: {
            values: ["pending", "sent", "failed"],
            message: "Invalid owner email status"
        },
        default: "pending"
    },

    // Time when EmailJS accepted the owner's notification.

    ownerEmailSentAt: {
        type: Date,
        default: null
    },

    // Number of owner notification attempts.

    ownerEmailAttempts: {
        type: Number,
        min: [0, "Email attempts cannot be negative"],
        default: 0,
        validate: {
            validator: Number.isInteger,
            message: "Email attempts must be an integer"
        }
    },

    // Time when the user redeemed the reward.

    redeemedAt: {
        type: Date,
        default: Date.now,
        immutable: true
    },

    completedAt: {
        type: Date,
        default: null
    }
};

const rewardRedemptionSchema = new mongoose.Schema(
    rewardRedemptionSchemaRules,
    {
        versionKey: false
    }
);

rewardRedemptionSchema.index({
    userId: 1,
    redeemedAt: -1
});

rewardRedemptionSchema.index({
    rewardId: 1,
    redeemedAt: -1
});

rewardRedemptionSchema.index({
    status: 1,
    redeemedAt: -1
});

rewardRedemptionSchema.index({
    ownerEmailStatus: 1,
    status: 1,
    redeemedAt: 1
});

const rewardRedemptionModel = mongoose.model(
    "RewardRedemption",
    rewardRedemptionSchema
);

module.exports = rewardRedemptionModel;