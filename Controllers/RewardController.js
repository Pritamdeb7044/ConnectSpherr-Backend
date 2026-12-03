const mongoose = require("mongoose");

const UserModel = require("../Models/UserModel");
const RewardModel = require("../Models/RewardModel");
const PointTransactionModel = require("../Models/PointTransactionModel");
const RewardRedemptionModel = require("../Models/RewardRedemptionModel");

const {
    sendRewardRedemptionRequestEmail
} = require("../Services/RewardMailService");


// =============================================================
// CONSTANTS
// =============================================================

const REWARD_STATUSES = [
    "active",
    "inactive",
    "out_of_stock"
];

const REDEMPTION_STATUSES = [
    "pending",
    "completed",
    "cancelled"
];

const TRANSACTION_TYPES = [
    "earned",
    "spent"
];

const OWNER_EMAIL_STATUSES = [
    "pending",
    "sent",
    "failed"
];

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const REWARD_SELECT =
    "_id title description pointsRequired voucherValue " +
    "voucherProvider stock expiryDate status createdAt updatedAt";

const REDEMPTION_SELECT =
    "_id userId rewardId rewardTitle pointsSpent " +
    "voucherValue voucherProvider deliveryEmail status " +
    "redeemedAt completedAt";


// =============================================================
// CUSTOM CONTROLLER ERROR
// =============================================================

class RewardControllerError extends Error {

    constructor(message, statusCode = 500, code = null) {

        super(message);

        this.name = "RewardControllerError";
        this.statusCode = statusCode;
        this.code = code;
    }
}


// =============================================================
// HELPER: THROW CONTROLLER ERROR
// =============================================================

function throwControllerError(message, statusCode = 500, code = null) {

    throw new RewardControllerError(
        message,
        statusCode,
        code
    );
}


// =============================================================
// HELPER: OBJECT ID VALIDATION
// =============================================================

function isValidObjectId(value) {

    if (value instanceof mongoose.Types.ObjectId) {
        return true;
    }

    return (
        typeof value === "string" &&
        /^[a-fA-F0-9]{24}$/.test(value)
    );
}


// =============================================================
// HELPER: NON-EMPTY STRING VALIDATION
// =============================================================

function isNonEmptyString(value) {

    return (
        typeof value === "string" &&
        value.trim().length > 0
    );
}


// =============================================================
// HELPER: INTEGER VALIDATION
// =============================================================

function isValidInteger(value, minimum = 0) {

    return (
        Number.isSafeInteger(value) &&
        value >= minimum
    );
}


// =============================================================
// HELPER: NUMBER VALIDATION
// =============================================================

function isValidNumber(value, minimum = 0) {

    return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= minimum
    );
}


// =============================================================
// HELPER: DATE VALIDATION
// =============================================================

function isValidDate(value) {

    if (
        value === null ||
        value === undefined ||
        value === ""
    ) {
        return false;
    }

    if (
        !(value instanceof Date) &&
        typeof value !== "string"
    ) {
        return false;
    }

    return !Number.isNaN(
        new Date(value).getTime()
    );
}


// =============================================================
// HELPER: EMAIL VALIDATION
// =============================================================

function isValidEmail(value) {

    return (
        typeof value === "string" &&
        EMAIL_REGEX.test(value.trim())
    );
}


// =============================================================
// HELPER: AUTHENTICATED USER VALIDATION
// =============================================================

function getAuthenticatedUserId(req) {

    if (!req.user || !req.user._id) {

        throwControllerError(
            "Unauthorized access",
            401,
            "UNAUTHORIZED"
        );
    }

    if (!isValidObjectId(req.user._id)) {

        throwControllerError(
            "Invalid authenticated user",
            401,
            "INVALID_AUTHENTICATED_USER"
        );
    }

    return req.user._id;
}


// =============================================================
// HELPER: REQUEST PARAMETER ID VALIDATION
// =============================================================

function validateRequestId(value, fieldName) {

    if (!isNonEmptyString(value)) {

        throwControllerError(
            `${fieldName} is required`,
            400,
            "MISSING_ID"
        );
    }

    const normalizedId = value.trim();

    if (!isValidObjectId(normalizedId)) {

        throwControllerError(
            `Invalid ${fieldName.toLowerCase()}`,
            400,
            "INVALID_ID"
        );
    }

    return normalizedId;
}


// =============================================================
// HELPER: VERIFY USER STILL EXISTS
// =============================================================

async function verifyUserExists(authenticatedUserId) {

    const user = await UserModel
        .findById(authenticatedUserId)
        .select("_id")
        .lean();

    if (!user) {

        throwControllerError(
            "User no longer exists",
            401,
            "AUTHENTICATED_USER_NOT_FOUND"
        );
    }

    return user;
}


// =============================================================
// HELPER: COMMON ERROR RESPONSE
// =============================================================

function handleControllerError(res, error, handlerName) {

    if (error instanceof RewardControllerError) {

        if (error.statusCode >= 500) {

            console.error(
                `${handlerName}:`,
                error.code,
                error.message
            );
        }

        return res.status(error.statusCode).json({

            message: error.message,

            status: "Failure"
        });
    }

    console.error(
        `${handlerName} error:`,
        error
    );

    return res.status(500).json({

        message: "Internal server error.",

        status: "Failure"
    });
}


// =============================================================
// HELPER: VALIDATE REWARD DATABASE DOCUMENT
// =============================================================

function validateRewardData(reward) {

    if (!reward || typeof reward !== "object") {

        throwControllerError(
            "Invalid reward data",
            500,
            "INVALID_REWARD_DATA"
        );
    }

    // Reward ID validation.

    if (!isValidObjectId(reward._id)) {

        throwControllerError(
            "Invalid reward data",
            500,
            "INVALID_REWARD_ID"
        );
    }

    // Reward title validation.

    if (!isNonEmptyString(reward.title)) {

        throwControllerError(
            "Invalid reward data",
            500,
            "INVALID_REWARD_TITLE"
        );
    }

    // Reward description validation.

    if (!isNonEmptyString(reward.description)) {

        throwControllerError(
            "Invalid reward data",
            500,
            "INVALID_REWARD_DESCRIPTION"
        );
    }

    // Voucher provider validation.

    if (!isNonEmptyString(reward.voucherProvider)) {

        throwControllerError(
            "Invalid reward data",
            500,
            "INVALID_VOUCHER_PROVIDER"
        );
    }

    // Points required validation.

    if (!isValidInteger(reward.pointsRequired, 1)) {

        throwControllerError(
            "Invalid reward points data",
            500,
            "INVALID_REWARD_POINTS"
        );
    }

    // Voucher value validation.

    if (!isValidNumber(reward.voucherValue, 0)) {

        throwControllerError(
            "Invalid reward voucher value",
            500,
            "INVALID_VOUCHER_VALUE"
        );
    }

    // Reward stock validation.

    if (!isValidInteger(reward.stock, 0)) {

        throwControllerError(
            "Invalid reward stock data",
            500,
            "INVALID_REWARD_STOCK"
        );
    }

    // Reward status validation.

    if (!REWARD_STATUSES.includes(reward.status)) {

        throwControllerError(
            "Invalid reward status data",
            500,
            "INVALID_REWARD_STATUS"
        );
    }

    // Expiry date validation.
    // null means that the reward does not expire.

    if (
        reward.expiryDate !== null &&
        reward.expiryDate !== undefined &&
        !isValidDate(reward.expiryDate)
    ) {

        throwControllerError(
            "Invalid reward expiry date",
            500,
            "INVALID_REWARD_EXPIRY"
        );
    }

    return true;
}


// =============================================================
// HELPER: VALIDATE REWARD AVAILABILITY
// =============================================================

function validateRewardAvailability(
    reward,
    currentTime = new Date()
) {

    if (reward.status === "inactive") {

        throwControllerError(
            "Reward is not available",
            404,
            "REWARD_UNAVAILABLE"
        );
    }

    if (
        reward.status === "out_of_stock" ||
        reward.stock === 0
    ) {

        throwControllerError(
            "Reward is out of stock",
            404,
            "REWARD_OUT_OF_STOCK"
        );
    }

    if (reward.status !== "active") {

        throwControllerError(
            "Reward is not available",
            404,
            "REWARD_UNAVAILABLE"
        );
    }

    if (
        reward.expiryDate !== null &&
        reward.expiryDate !== undefined
    ) {

        const expiryTime = new Date(
            reward.expiryDate
        );

        if (expiryTime <= currentTime) {

            throwControllerError(
                "Reward has expired",
                404,
                "REWARD_EXPIRED"
            );
        }
    }

    return true;
}


// =============================================================
// HELPER: VALIDATE REDEMPTION DOCUMENT
// =============================================================

function validateRedemptionData(
    redemption,
    authenticatedUserId
) {

    if (
        !redemption ||
        typeof redemption !== "object"
    ) {

        throwControllerError(
            "Invalid redemption data",
            500,
            "INVALID_REDEMPTION_DATA"
        );
    }

    // Redemption ID validation.

    if (!isValidObjectId(redemption._id)) {

        throwControllerError(
            "Invalid redemption data",
            500,
            "INVALID_REDEMPTION_ID"
        );
    }

    // Ownership validation.

    if (!isValidObjectId(redemption.userId)) {

        throwControllerError(
            "Invalid redemption ownership data",
            500,
            "INVALID_REDEMPTION_OWNER"
        );
    }

    if (
        redemption.userId.toString() !==
        authenticatedUserId.toString()
    ) {

        throwControllerError(
            "Invalid redemption ownership data",
            500,
            "REDEMPTION_OWNERSHIP_MISMATCH"
        );
    }

    // Reward reference validation.

    if (
        redemption.rewardId !== null &&
        redemption.rewardId !== undefined &&
        !isValidObjectId(redemption.rewardId)
    ) {

        throwControllerError(
            "Invalid redemption reward data",
            500,
            "INVALID_REDEMPTION_REWARD_ID"
        );
    }

    // Reward title snapshot validation.

    if (!isNonEmptyString(redemption.rewardTitle)) {

        throwControllerError(
            "Invalid redemption reward data",
            500,
            "INVALID_REDEMPTION_TITLE"
        );
    }

    // Points spent validation.

    if (!isValidInteger(redemption.pointsSpent, 1)) {

        throwControllerError(
            "Invalid redemption points data",
            500,
            "INVALID_REDEMPTION_POINTS"
        );
    }

    // Voucher value validation.

    if (!isValidNumber(redemption.voucherValue, 0)) {

        throwControllerError(
            "Invalid redemption voucher data",
            500,
            "INVALID_REDEMPTION_VALUE"
        );
    }

    // Voucher provider validation.

    if (!isNonEmptyString(redemption.voucherProvider)) {

        throwControllerError(
            "Invalid redemption voucher data",
            500,
            "INVALID_REDEMPTION_PROVIDER"
        );
    }

    // Redemption status validation.

    if (!REDEMPTION_STATUSES.includes(redemption.status)) {

        throwControllerError(
            "Invalid redemption status data",
            500,
            "INVALID_REDEMPTION_STATUS"
        );
    }

    // Redemption date validation.

    if (!isValidDate(redemption.redeemedAt)) {

        throwControllerError(
            "Invalid redemption date data",
            500,
            "INVALID_REDEMPTION_DATE"
        );
    }

    /*
        Existing redemption records may not contain deliveryEmail.

        Missing deliveryEmail is allowed for historical records.
        New redemption documents must contain a valid email.
    */

    if (
        redemption.deliveryEmail !== null &&
        redemption.deliveryEmail !== undefined &&
        !isValidEmail(redemption.deliveryEmail)
    ) {

        throwControllerError(
            "Invalid redemption delivery email",
            500,
            "INVALID_DELIVERY_EMAIL"
        );
    }

    // Completion date validation.

    if (
        redemption.completedAt !== null &&
        redemption.completedAt !== undefined &&
        !isValidDate(redemption.completedAt)
    ) {

        throwControllerError(
            "Invalid redemption completion date",
            500,
            "INVALID_COMPLETION_DATE"
        );
    }

    return true;
}


// =============================================================
// HELPER: PREPARE SAFE REDEMPTION RESPONSE
// =============================================================

function prepareRedemptionResponse(redemption) {

    /*
        Explicitly allow only fields required by the frontend.

        Never expose:

            voucherCode
            userId
            ownerEmailSentAt
            ownerEmailAttempts

        The owner's email processing status is returned separately
        by the redemption creation endpoint.
    */

    return {

        _id: redemption._id,

        rewardId: redemption.rewardId,

        rewardTitle: redemption.rewardTitle,

        pointsSpent: redemption.pointsSpent,

        voucherValue: redemption.voucherValue,

        voucherProvider: redemption.voucherProvider,

        deliveryEmail: redemption.deliveryEmail ?? null,

        status: redemption.status,

        redeemedAt: redemption.redeemedAt,

        completedAt: redemption.completedAt ?? null
    };
}


// =============================================================
// HELPER: VALIDATE POINT TRANSACTION DOCUMENT
// =============================================================

function validatePointTransaction(
    transaction,
    authenticatedUserId
) {

    if (
        !transaction ||
        typeof transaction !== "object"
    ) {

        throwControllerError(
            "Invalid transaction history data",
            500
        );
    }

    // Transaction ID validation.

    if (!isValidObjectId(transaction._id)) {

        throwControllerError(
            "Invalid transaction history data",
            500
        );
    }

    // User ID validation.

    if (!isValidObjectId(transaction.userId)) {

        throwControllerError(
            "Invalid transaction ownership data",
            500
        );
    }

    // Ownership validation.

    if (
        transaction.userId.toString() !==
        authenticatedUserId.toString()
    ) {

        throwControllerError(
            "Invalid transaction ownership data",
            500
        );
    }

    // Transaction type validation.

    if (!TRANSACTION_TYPES.includes(transaction.type)) {

        throwControllerError(
            "Invalid transaction history data",
            500
        );
    }

    // Transaction points validation.

    if (!isValidInteger(transaction.points, 1)) {

        throwControllerError(
            "Invalid transaction points data",
            500
        );
    }

    // Remaining balance validation.

    if (!isValidInteger(transaction.balanceAfter, 0)) {

        throwControllerError(
            "Invalid transaction balance data",
            500
        );
    }

    // Transaction description validation.

    if (!isNonEmptyString(transaction.description)) {

        throwControllerError(
            "Invalid transaction description",
            500
        );
    }

    // Transaction date validation.

    if (!isValidDate(transaction.createdAt)) {

        throwControllerError(
            "Invalid transaction date data",
            500
        );
    }

    // Optional references validation.

    const referenceFields = [
        "activityId",
        "rewardId",
        "redemptionId"
    ];

    for (const field of referenceFields) {

        const value = transaction[field];

        if (
            value !== null &&
            value !== undefined &&
            !isValidObjectId(value)
        ) {

            throwControllerError(
                "Invalid transaction reference data",
                500
            );
        }
    }

    return true;
}


// =============================================================
// HELPER: SEND OWNER REDEMPTION NOTIFICATION
// =============================================================

async function notifyRewardOwner(redemption, userName) {

    /*
        IMPORTANT:

        This function must only be called AFTER the MongoDB
        redemption transaction has successfully committed.

        Never send external emails inside withTransaction().
        MongoDB may automatically retry a transaction callback.
    */

    let ownerEmailStatus = "pending";
    let ownerEmailSentAt = null;

    try {

        // Validate configured owner's email.

        const ownerEmail = (
            process.env.REWARD_OWNER_EMAIL?.replace(/^"|"$/g, "").trim() ||
            "pritamdeb9123@gmail.com"
        );
        if (!isValidEmail(ownerEmail)) {

            throw new Error(
                "Reward owner email is not configured correctly"
            );
        }

        // Validate user's registered delivery email.

        if (!isValidEmail(redemption.deliveryEmail)) {

            throw new Error(
                "Invalid redemption delivery email"
            );
        }

        // Record the email processing attempt.

        const attemptUpdateResult =
            await RewardRedemptionModel.updateOne(
                {
                    _id: redemption._id,
                    status: "pending",
                    ownerEmailStatus: {
                        $in: ["pending", "failed"]
                    }
                },
                {
                    $inc: {
                        ownerEmailAttempts: 1
                    }
                }
            );

        if (attemptUpdateResult.modifiedCount !== 1) {

            throw new Error(
                "Unable to record owner email attempt"
            );
        }

        // Send email to the platform owner.

        const emailResponse =
            await sendRewardRedemptionRequestEmail({

                ownerEmail: ownerEmail.trim(),

                userName: userName,

                userEmail: redemption.deliveryEmail,

                rewardTitle: redemption.rewardTitle,

                voucherProvider: redemption.voucherProvider,

                voucherValue: redemption.voucherValue,

                pointsSpent: redemption.pointsSpent,

                redemptionId: redemption._id.toString(),

                redeemedAt: new Date(
                    redemption.redeemedAt
                ).toISOString()
            });

        // Validate EmailJS response.

        if (
            !emailResponse ||
            emailResponse.status !== 200
        ) {

            throw new Error(
                "EmailJS did not accept the redemption request"
            );
        }

        ownerEmailStatus = "sent";

        ownerEmailSentAt = new Date();

        console.log(
            "Reward owner notification accepted:",
            redemption._id.toString()
        );

    } catch (emailError) {

        ownerEmailStatus = "failed";

        ownerEmailSentAt = null;

        console.error(
            "Reward owner notification failed:",
            redemption._id.toString(),
            emailError
        );
    }


    // =========================================================
    // STORE EMAIL PROCESSING RESULT
    // =========================================================

    try {

        const trackingUpdateResult =
            await RewardRedemptionModel.updateOne(
                {
                    _id: redemption._id,

                    // Do not overwrite an already successful email
                    // status with a failed attempt.
                    ownerEmailStatus: {
                        $ne: "sent"
                    }
                },
                {
                    $set: {

                        ownerEmailStatus,

                        ownerEmailSentAt
                    }
                }
            );

        if (trackingUpdateResult.matchedCount !== 1) {

            console.warn(
                "Owner email tracking record was not updated:",
                redemption._id.toString()
            );
        }

    } catch (trackingError) {

        /*
            The redemption has already committed.

            A tracking failure must not cause the redemption
            endpoint to return an incorrect failure response.
        */

        console.error(
            "Reward email tracking update failed:",
            redemption._id.toString(),
            trackingError
        );
    }

    return {

        ownerEmailStatus,

        ownerEmailSentAt
    };
}


// =============================================================
// 1. GET ALL AVAILABLE REWARDS
// =============================================================

async function getAllRewardHandler(req, res) {

    try {

        // Authentication validation.

        getAuthenticatedUserId(req);

        const currentTime = new Date();


        // =====================================================
        // FETCH AVAILABLE REWARDS
        // =====================================================

        const rewards = await RewardModel.find({

            status: "active",

            stock: {
                $gt: 0
            },

            $or: [

                {
                    expiryDate: null
                },

                {
                    expiryDate: {
                        $gt: currentTime
                    }
                }
            ]
        })

            .select(
                "_id title description pointsRequired " +
                "voucherValue voucherProvider stock " +
                "expiryDate status createdAt"
            )

            .sort({

                pointsRequired: 1,

                createdAt: -1,

                _id: -1
            })

            .lean();


        // =====================================================
        // DEFENSIVE RESPONSE VALIDATION
        // =====================================================

        if (!Array.isArray(rewards)) {

            throwControllerError(
                "Invalid reward data",
                500
            );
        }

        const validRewards = rewards.filter((reward) => {

            try {

                validateRewardData(reward);

                validateRewardAvailability(
                    reward,
                    currentTime
                );

                return true;

            } catch (error) {

                console.warn(
                    "Skipping invalid or unavailable reward:",
                    reward?._id,
                    error.message
                );

                return false;
            }
        });


        // =====================================================
        // SUCCESS RESPONSE
        // =====================================================

        return res.status(200).json({

            message: "Available rewards fetched successfully",

            status: "success",

            count: validRewards.length,

            data: validRewards
        });

    } catch (error) {

        return handleControllerError(
            res,
            error,
            "getAllRewardHandler"
        );
    }
}


// =============================================================
// 2. GET SINGLE REWARD
// =============================================================

async function getRewardHandler(req, res) {

    try {

        // Authentication validation.

        getAuthenticatedUserId(req);


        // Reward ID validation.

        const rewardId = validateRequestId(
            req.params?.rewardId,
            "Reward ID"
        );


        // =====================================================
        // FETCH REWARD
        // =====================================================

        const reward = await RewardModel
            .findById(rewardId)
            .select(REWARD_SELECT)
            .lean();

        if (!reward) {

            throwControllerError(
                "Reward not found",
                404,
                "REWARD_NOT_FOUND"
            );
        }


        // =====================================================
        // VALIDATE REWARD
        // =====================================================

        validateRewardData(reward);

        validateRewardAvailability(
            reward,
            new Date()
        );


        // =====================================================
        // SUCCESS RESPONSE
        // =====================================================

        return res.status(200).json({

            message: "Reward fetched successfully",

            status: "success",

            data: reward
        });

    } catch (error) {

        return handleControllerError(
            res,
            error,
            "getRewardHandler"
        );
    }
}


// =============================================================
// 3. GET AUTHENTICATED USER'S POINTS
// =============================================================

async function getMyPointsHandler(req, res) {

    try {

        const authenticatedUserId =
            getAuthenticatedUserId(req);


        // =====================================================
        // FETCH USER
        // =====================================================

        const user = await UserModel
            .findById(authenticatedUserId)
            .select("_id points")
            .lean();

        if (!user) {

            throwControllerError(
                "User no longer exists",
                401,
                "AUTHENTICATED_USER_NOT_FOUND"
            );
        }


        // =====================================================
        // VALIDATE USER POINTS
        // =====================================================

        if (!isValidInteger(user.points, 0)) {

            throwControllerError(
                "Invalid user points data",
                500,
                "INVALID_USER_POINTS"
            );
        }


        // =====================================================
        // SUCCESS RESPONSE
        // =====================================================

        return res.status(200).json({

            message: "Points fetched successfully",

            status: "success",

            data: {

                points: user.points
            }
        });

    } catch (error) {

        return handleControllerError(
            res,
            error,
            "getMyPointsHandler"
        );
    }
}


// =============================================================
// 4. GET AUTHENTICATED USER'S POINTS HISTORY
// =============================================================

async function getMyPointsHistoryHandler(req, res) {

    try {

        const authenticatedUserId =
            getAuthenticatedUserId(req);

        await verifyUserExists(
            authenticatedUserId
        );


        // =====================================================
        // FETCH USER'S POINT TRANSACTIONS
        // =====================================================

        const transactions =
            await PointTransactionModel.find({

                userId: authenticatedUserId
            })

                /*
                    userId must be selected because ownership
                    validation is performed below.
                */

                .select(

                    "_id userId type points balanceAfter " +

                    "activityId rewardId redemptionId " +

                    "description createdAt"
                )

                .sort({

                    createdAt: -1,

                    _id: -1
                })

                .lean();


        // =====================================================
        // VALIDATE QUERY RESULT
        // =====================================================

        if (!Array.isArray(transactions)) {

            throwControllerError(
                "Invalid transaction history data",
                500
            );
        }


        // =====================================================
        // VALIDATE TRANSACTIONS
        // =====================================================

        const validTransactions = [];

        for (const transaction of transactions) {

            validatePointTransaction(
                transaction,
                authenticatedUserId
            );

            // Remove internal ownership field.

            const {
                userId,
                ...safeTransaction
            } = transaction;

            validTransactions.push(
                safeTransaction
            );
        }


        // =====================================================
        // SUCCESS RESPONSE
        // =====================================================

        return res.status(200).json({

            message: "Point transaction history fetched successfully",

            status: "success",

            count: validTransactions.length,

            data: validTransactions
        });

    } catch (error) {

        return handleControllerError(
            res,
            error,
            "getMyPointsHistoryHandler"
        );
    }
}


// =============================================================
// 5. REDEEM REWARD
// =============================================================

async function redeemRewardHandler(req, res) {

    let session = null;

    let redemptionResult = null;

    let newBalance = null;

    let remainingStock = null;

    let userName = null;


    try {

        // =====================================================
        // 1. AUTHENTICATION VALIDATION
        // =====================================================

        const authenticatedUserId =
            getAuthenticatedUserId(req);


        // =====================================================
        // 2. REWARD ID VALIDATION
        // =====================================================

        const rewardId = validateRequestId(
            req.params?.rewardId,
            "Reward ID"
        );


        // =====================================================
        // 3. VALIDATE EMAIL CONFIGURATION
        // =====================================================

        /*
            Reject redemption before deducting points if the
            owner email configuration is missing.

            Temporary EmailJS failures after a successful
            transaction are handled separately.
        */

        const resolvedOwnerEmail =
            process.env.REWARD_OWNER_EMAIL?.replace(/^"|"$/g, "").trim() ||
            "pritamdeb9123@gmail.com";

        if (!isValidEmail(resolvedOwnerEmail)) {
            throwControllerError(
                "Reward redemption is temporarily unavailable",
                503,
                "INVALID_REWARD_OWNER_EMAIL"
            );
        }

        const requiredEmailEnvironmentVariables = [

            "MAIL_SENDER_SERVICE_ID",

            "MAIL_SENDER_PUBLIC_KEY",

            "MAIL_SENDER_PRIVATE_KEY",

            "REWARD_REDEMPTION_TEMPLATE_ID"
        ];

        for (
            const variableName
            of requiredEmailEnvironmentVariables
        ) {

            if (
                !isNonEmptyString(
                    process.env[variableName]
                )
            ) {

                console.error(
                    "Missing reward email configuration:",
                    variableName
                );

                throwControllerError(
                    "Reward redemption is temporarily unavailable",
                    503,
                    "EMAIL_CONFIGURATION_MISSING"
                );
            }
        }


        // =====================================================
        // 4. START MONGODB SESSION
        // =====================================================

        session = await mongoose.startSession();


        // =====================================================
        // 5. START TRANSACTION
        // =====================================================

        await session.withTransaction(async () => {

            /*
                MongoDB may retry this callback.

                Reset the result variables so they always
                represent the current transaction attempt.
            */

            redemptionResult = null;

            newBalance = null;

            remainingStock = null;

            userName = null;

            const currentTime = new Date();


            // =================================================
            // 6. FETCH AUTHENTICATED USER
            // =================================================

            const user = await UserModel
                .findById(authenticatedUserId)
                .select("_id name email points")
                .session(session)
                .lean();

            if (!user) {

                throwControllerError(
                    "User no longer exists",
                    401,
                    "AUTHENTICATED_USER_NOT_FOUND"
                );
            }


            // =================================================
            // 7. VALIDATE USER'S REGISTERED EMAIL
            // =================================================

            /*
                The delivery email must come directly from
                the authenticated user's database document.

                Never accept the delivery email from:

                    req.body
                    req.query
                    req.params
                    frontend localStorage
            */

            if (!isValidEmail(user.email)) {

                throwControllerError(
                    "Your registered email address is invalid",
                    400,
                    "INVALID_USER_EMAIL"
                );
            }

            const deliveryEmail =
                user.email.trim().toLowerCase();

            userName = isNonEmptyString(user.name)

                ? user.name.trim()

                : "ConnectSpherr User";


            // =================================================
            // 8. VALIDATE USER POINTS
            // =================================================

            if (!isValidInteger(user.points, 0)) {

                throwControllerError(
                    "Invalid user points data",
                    500,
                    "INVALID_USER_POINTS"
                );
            }


            // =================================================
            // 9. FETCH REWARD
            // =================================================

            const reward = await RewardModel
                .findById(rewardId)
                .select(REWARD_SELECT)
                .session(session)
                .lean();

            if (!reward) {

                throwControllerError(
                    "Reward not found",
                    404,
                    "REWARD_NOT_FOUND"
                );
            }


            // =================================================
            // 10. VALIDATE REWARD DATABASE DATA
            // =================================================

            validateRewardData(reward);


            // =================================================
            // 11. VALIDATE REWARD AVAILABILITY
            // =================================================

            validateRewardAvailability(
                reward,
                currentTime
            );


            // =================================================
            // 12. VALIDATE SUFFICIENT POINTS
            // =================================================

            if (user.points < reward.pointsRequired) {

                throwControllerError(
                    "Insufficient points to redeem this reward",
                    400,
                    "INSUFFICIENT_POINTS"
                );
            }


            // =================================================
            // 13. ATOMIC USER POINT DEDUCTION
            // =================================================

            /*
                The conditional update prevents the user's
                points from becoming negative during concurrent
                redemption requests.
            */

            const userUpdateResult =
                await UserModel.updateOne(

                    {

                        _id: authenticatedUserId,

                        points: {

                            $gte: reward.pointsRequired
                        }
                    },

                    {

                        $inc: {

                            points: -reward.pointsRequired
                        }
                    },

                    {

                        session
                    }
                );

            if (userUpdateResult.modifiedCount !== 1) {

                throwControllerError(
                    "User points changed. Please try again",
                    409,
                    "USER_POINTS_UPDATE_FAILED"
                );
            }


            // Calculate updated user balance.

            newBalance =
                user.points - reward.pointsRequired;

            if (!isValidInteger(newBalance, 0)) {

                throwControllerError(
                    "Invalid updated points balance",
                    500,
                    "INVALID_NEW_BALANCE"
                );
            }


            // =================================================
            // 14. CALCULATE REMAINING REWARD STOCK
            // =================================================

            remainingStock = reward.stock - 1;

            if (!isValidInteger(remainingStock, 0)) {

                throwControllerError(
                    "Invalid remaining reward stock",
                    500,
                    "INVALID_REMAINING_STOCK"
                );
            }


            // =================================================
            // 15. DETERMINE UPDATED REWARD STATUS
            // =================================================

            const updatedRewardStatus =

                remainingStock === 0

                    ? "out_of_stock"

                    : "active";


            // =================================================
            // 16. ATOMIC REWARD STOCK DEDUCTION
            // =================================================

            /*
                RewardModel's pre("save") middleware does not
                execute when using updateOne().

                Therefore, update the reward status explicitly
                when deducting stock.
            */

            const rewardUpdateResult =
                await RewardModel.updateOne(

                    {

                        _id: reward._id,

                        stock: {

                            $gt: 0
                        },

                        status: "active",

                        $or: [

                            {
                                expiryDate: null
                            },

                            {
                                expiryDate: {

                                    $gt: new Date()
                                }
                            }
                        ]
                    },

                    {

                        $inc: {

                            stock: -1
                        },

                        $set: {

                            status: updatedRewardStatus
                        }
                    },

                    {

                        session,

                        runValidators: true
                    }
                );

            if (rewardUpdateResult.modifiedCount !== 1) {

                throwControllerError(
                    "Reward stock is no longer available",
                    409,
                    "REWARD_STOCK_UPDATE_FAILED"
                );
            }


            // =================================================
            // 17. CREATE PENDING REDEMPTION DOCUMENT
            // =================================================

            /*
                Store reward information as a snapshot.

                Store the user's registered email so the correct
                delivery address remains available even if the
                user changes their profile later.
            */

            const redemptionDocuments =
                await RewardRedemptionModel.create(

                    [

                        {

                            userId: authenticatedUserId,

                            rewardId: reward._id,

                            rewardTitle: reward.title,

                            pointsSpent: reward.pointsRequired,

                            voucherValue: reward.voucherValue,

                            voucherProvider: reward.voucherProvider,

                            // Voucher code will be sent manually.

                            voucherCode: null,

                            // Registered email snapshot.

                            deliveryEmail: deliveryEmail,

                            // Actual reward fulfilment status.

                            status: "pending",

                            // Owner email processing status.

                            ownerEmailStatus: "pending",

                            ownerEmailSentAt: null,

                            ownerEmailAttempts: 0,

                            redeemedAt: currentTime,

                            completedAt: null
                        }
                    ],

                    {

                        session
                    }
                );


            // =================================================
            // 18. VALIDATE CREATED REDEMPTION
            // =================================================

            if (
                !Array.isArray(redemptionDocuments) ||
                redemptionDocuments.length !== 1
            ) {

                throwControllerError(
                    "Reward redemption creation failed",
                    500,
                    "REDEMPTION_CREATION_FAILED"
                );
            }

            const redemption =
                redemptionDocuments[0];

            if (
                !redemption ||
                !isValidObjectId(redemption._id)
            ) {

                throwControllerError(
                    "Reward redemption creation failed",
                    500,
                    "REDEMPTION_CREATION_FAILED"
                );
            }

            validateRedemptionData(
                redemption,
                authenticatedUserId
            );


            // =================================================
            // 19. CREATE POINT TRANSACTION
            // =================================================

            /*
                Every successful points deduction must have
                a corresponding PointTransaction document.

                If this operation fails, the entire MongoDB
                transaction must be rolled back.
            */

            const pointTransactionDocuments =
                await PointTransactionModel.create(

                    [

                        {

                            userId: authenticatedUserId,

                            type: "spent",

                            points: reward.pointsRequired,

                            balanceAfter: newBalance,

                            activityId: null,

                            rewardId: reward._id,

                            redemptionId: redemption._id,

                            description:
                                `Redeemed reward: ${reward.title}`,

                            createdAt: currentTime
                        }
                    ],

                    {

                        session
                    }
                );


            // =================================================
            // 20. VALIDATE POINT TRANSACTION CREATION
            // =================================================

            if (
                !Array.isArray(pointTransactionDocuments) ||
                pointTransactionDocuments.length !== 1
            ) {

                throwControllerError(
                    "Point transaction creation failed",
                    500,
                    "POINT_TRANSACTION_CREATION_FAILED"
                );
            }

            const pointTransaction =
                pointTransactionDocuments[0];

            if (
                !pointTransaction ||
                !isValidObjectId(pointTransaction._id)
            ) {

                throwControllerError(
                    "Point transaction creation failed",
                    500,
                    "POINT_TRANSACTION_CREATION_FAILED"
                );
            }

            validatePointTransaction(
                pointTransaction,
                authenticatedUserId
            );


            // =================================================
            // 21. STORE TRANSACTION RESULT
            // =================================================

            redemptionResult = redemption.toObject();

        }, {

            readPreference: "primary",

            readConcern: {

                level: "snapshot"
            },

            writeConcern: {

                w: "majority"
            }
        });


    } catch (error) {

        // =====================================================
        // 22. TRANSACTION ERROR HANDLING
        // =====================================================

        /*
            If any operation inside withTransaction() fails,
            MongoDB aborts the transaction.

            Points deduction, stock deduction, redemption creation
            and point transaction creation are rolled back together.

            An unresolved commit result is a special case:
            the client should verify its history before retrying.
        */

        if (
            typeof error.hasErrorLabel === "function" &&
            error.hasErrorLabel(
                "UnknownTransactionCommitResult"
            )
        ) {

            console.error(
                "Reward transaction commit result is uncertain:",
                error
            );

            return res.status(503).json({

                message:
                    "Redemption result could not be confirmed. " +
                    "Please check your redemption history before retrying.",

                status: "Failure"
            });
        }

        return handleControllerError(
            res,
            error,
            "redeemRewardHandler"
        );

    } finally {

        // =====================================================
        // 23. ALWAYS CLOSE MONGODB SESSION
        // =====================================================

        if (session) {

            try {

                await session.endSession();

            } catch (sessionError) {

                console.error(
                    "Reward redemption session cleanup failed:",
                    sessionError
                );
            }
        }
    }


    // =========================================================
    // 24. VERIFY COMMITTED REDEMPTION RESULT
    // =========================================================

    if (
        !redemptionResult ||
        !isValidObjectId(redemptionResult._id)
    ) {

        console.error(
            "Missing redemption result after transaction"
        );

        return res.status(500).json({

            message:
                "Redemption result could not be confirmed. " +
                "Please check your redemption history.",

            status: "Failure"
        });
    }


    // =========================================================
    // 25. SEND OWNER EMAIL AFTER TRANSACTION COMMIT
    // =========================================================

    /*
        At this point:

            User points have been deducted.
            Reward stock has been deducted.
            Reward redemption has been created.
            Point transaction has been created.

        EmailJS is an external service and cannot participate
        in the MongoDB transaction.

        Therefore, email failure must never incorrectly report
        the committed redemption as unsuccessful.
    */

    let notificationResult = {

        ownerEmailStatus: "pending",

        ownerEmailSentAt: null
    };

    try {

        notificationResult =
            await notifyRewardOwner(
                redemptionResult,
                userName
            );

    } catch (notificationError) {

        console.error(
            "Unexpected reward notification error:",
            redemptionResult._id.toString(),
            notificationError
        );

        /*
            The redemption remains pending.

            The owner must process or retry this notification
            separately without deducting points again.
        */
    }


    // =========================================================
    // 26. PREPARE SUCCESS MESSAGE
    // =========================================================

    const ownerEmailAccepted =

        notificationResult.ownerEmailStatus === "sent";

    const responseMessage = ownerEmailAccepted

        ? "Reward redemption request submitted successfully"

        : "Reward redemption request saved successfully. " +
          "Owner notification is awaiting processing.";


    // =========================================================
    // 27. RETURN SUCCESS RESPONSE
    // =========================================================

    return res.status(201).json({

        message: responseMessage,

        status: "success",

        data: {

            redemption: prepareRedemptionResponse(
                redemptionResult
            ),

            points: {

                pointsSpent: redemptionResult.pointsSpent,

                balanceAfter: newBalance
            },

            reward: {

                remainingStock: remainingStock
            },

            notification: {

                ownerEmailStatus:
                    notificationResult.ownerEmailStatus
            }
        }
    });
}


// =============================================================
// 6. GET AUTHENTICATED USER'S REDEMPTION HISTORY
// =============================================================

async function getMyRedemptionsHandler(req, res) {

    try {

        // =====================================================
        // AUTHENTICATION VALIDATION
        // =====================================================

        const authenticatedUserId =
            getAuthenticatedUserId(req);


        // =====================================================
        // VERIFY USER STILL EXISTS
        // =====================================================

        await verifyUserExists(
            authenticatedUserId
        );


        // =====================================================
        // FETCH ONLY CURRENT USER'S REDEMPTIONS
        // =====================================================

        const redemptions =
            await RewardRedemptionModel.find({

                userId: authenticatedUserId
            })

                /*
                    voucherCode is intentionally excluded.

                    Voucher codes must never be returned
                    to the frontend.
                */

                .select(REDEMPTION_SELECT)

                .sort({

                    redeemedAt: -1,

                    _id: -1
                })

                .lean();


        // =====================================================
        // VALIDATE QUERY RESULT
        // =====================================================

        if (!Array.isArray(redemptions)) {

            throwControllerError(
                "Invalid redemption data",
                500
            );
        }


        // =====================================================
        // VALIDATE AND PREPARE REDEMPTIONS
        // =====================================================

        const responseData = [];

        for (const redemption of redemptions) {

            validateRedemptionData(
                redemption,
                authenticatedUserId
            );

            responseData.push(

                prepareRedemptionResponse(
                    redemption
                )
            );
        }


        // =====================================================
        // SUCCESS RESPONSE
        // =====================================================

        return res.status(200).json({

            message: "Redemption history fetched successfully",

            status: "success",

            count: responseData.length,

            data: responseData
        });

    } catch (error) {

        return handleControllerError(
            res,
            error,
            "getMyRedemptionsHandler"
        );
    }
}


// =============================================================
// 7. GET SINGLE USER REDEMPTION
// =============================================================

async function getMyRedemptionHandler(req, res) {

    try {

        // =====================================================
        // AUTHENTICATION VALIDATION
        // =====================================================

        const authenticatedUserId =
            getAuthenticatedUserId(req);


        // =====================================================
        // VERIFY USER STILL EXISTS
        // =====================================================

        await verifyUserExists(
            authenticatedUserId
        );


        // =====================================================
        // REDEMPTION ID VALIDATION
        // =====================================================

        const redemptionId = validateRequestId(

            req.params?.redemptionId,

            "Redemption ID"
        );


        // =====================================================
        // FETCH REDEMPTION WITH OWNERSHIP ENFORCEMENT
        // =====================================================

        /*
            Query using both:

                redemption ID
                authenticated user ID

            A user must never access another user's redemption.
        */

        const redemption =
            await RewardRedemptionModel.findOne({

                _id: redemptionId,

                userId: authenticatedUserId
            })

                .select(REDEMPTION_SELECT)

                .lean();


        // =====================================================
        // NOT FOUND / OWNERSHIP FAILURE
        // =====================================================

        if (!redemption) {

            throwControllerError(
                "Redemption not found",
                404,
                "REDEMPTION_NOT_FOUND"
            );
        }


        // =====================================================
        // VALIDATE REDEMPTION
        // =====================================================

        validateRedemptionData(
            redemption,
            authenticatedUserId
        );


        // =====================================================
        // PREPARE SAFE RESPONSE
        // =====================================================

        const responseData =
            prepareRedemptionResponse(
                redemption
            );


        // =====================================================
        // SUCCESS RESPONSE
        // =====================================================

        return res.status(200).json({

            message: "Redemption fetched successfully",

            status: "success",

            data: responseData
        });

    } catch (error) {

        return handleControllerError(
            res,
            error,
            "getMyRedemptionHandler"
        );
    }
}


// =============================================================
// 8. CREATE REWARD — OWNER ONLY
// =============================================================

async function createRewardHandler(req, res) {

    try {

        // =====================================================
        // 1. AUTHENTICATION VALIDATION
        // =====================================================

        const authenticatedUserId =
            getAuthenticatedUserId(req);


        // =====================================================
        // 2. OWNER AUTHORIZATION
        // =====================================================

        /*
            ConnectSpherr currently does not have an admin panel.

            Only the configured platform owner should be able
            to create rewards through this endpoint.

            If REWARD_OWNER_USER_ID is not configured,
            reward creation through this API is disabled.
        */

        const ownerUserId =
            process.env.REWARD_OWNER_USER_ID;

        if (
            !isValidObjectId(ownerUserId) ||

            authenticatedUserId.toString() !==
            ownerUserId.toLowerCase()
        ) {

            throwControllerError(
                "You are not authorized to create rewards",
                403,
                "REWARD_OWNER_ACCESS_REQUIRED"
            );
        }

        await verifyUserExists(
            authenticatedUserId
        );


        // =====================================================
        // 3. REQUEST BODY VALIDATION
        // =====================================================

        if (
            !req.body ||
            typeof req.body !== "object" ||
            Array.isArray(req.body)
        ) {

            throwControllerError(
                "Invalid request body",
                400
            );
        }

        const {

            title,

            description,

            pointsRequired,

            voucherValue,

            voucherProvider,

            stock,

            expiryDate,

            status

        } = req.body;


        // =====================================================
        // 4. TITLE VALIDATION
        // =====================================================

        if (!isNonEmptyString(title)) {

            throwControllerError(
                "Reward title is required",
                400
            );
        }

        const normalizedTitle = title.trim();

        if (
            normalizedTitle.length < 3 ||
            normalizedTitle.length > 100
        ) {

            throwControllerError(
                "Reward title must contain between 3 and 100 characters",
                400
            );
        }


        // =====================================================
        // 5. DESCRIPTION VALIDATION
        // =====================================================

        if (!isNonEmptyString(description)) {

            throwControllerError(
                "Reward description is required",
                400
            );
        }

        const normalizedDescription =
            description.trim();

        if (
            normalizedDescription.length < 10 ||
            normalizedDescription.length > 1000
        ) {

            throwControllerError(
                "Reward description must contain between 10 and 1000 characters",
                400
            );
        }


        // =====================================================
        // 6. VOUCHER PROVIDER VALIDATION
        // =====================================================

        if (!isNonEmptyString(voucherProvider)) {

            throwControllerError(
                "Voucher provider is required",
                400
            );
        }

        const normalizedProvider =
            voucherProvider.trim();

        if (
            normalizedProvider.length < 2 ||
            normalizedProvider.length > 100
        ) {

            throwControllerError(
                "Voucher provider must contain between 2 and 100 characters",
                400
            );
        }


        // =====================================================
        // 7. POINTS REQUIRED VALIDATION
        // =====================================================

        if (!isValidInteger(pointsRequired, 1)) {

            throwControllerError(
                "Points required must be a positive integer",
                400
            );
        }


        // =====================================================
        // 8. VOUCHER VALUE VALIDATION
        // =====================================================

        if (!isValidNumber(voucherValue, 0)) {

            throwControllerError(
                "Voucher value must be a non-negative number",
                400
            );
        }


        // =====================================================
        // 9. STOCK VALIDATION
        // =====================================================

        if (!isValidInteger(stock, 0)) {

            throwControllerError(
                "Reward stock must be a non-negative integer",
                400
            );
        }


        // =====================================================
        // 10. STATUS VALIDATION
        // =====================================================

        const rewardStatus =
            status ?? "active";

        if (!REWARD_STATUSES.includes(rewardStatus)) {

            throwControllerError(
                "Invalid reward status",
                400
            );
        }


        // =====================================================
        // 11. EXPIRY DATE VALIDATION
        // =====================================================

        let normalizedExpiryDate = null;

        if (
            expiryDate !== undefined &&
            expiryDate !== null &&
            expiryDate !== ""
        ) {

            if (!isValidDate(expiryDate)) {

                throwControllerError(
                    "Expiry date must be a valid date",
                    400
                );
            }

            normalizedExpiryDate =
                new Date(expiryDate);
        }


        // =====================================================
        // 12. BUSINESS RULE VALIDATION
        // =====================================================

        // An active reward must have available stock.

        if (
            rewardStatus === "active" &&
            stock === 0
        ) {

            throwControllerError(
                "An active reward must have stock greater than 0",
                400
            );
        }

        // An out-of-stock reward cannot contain available stock.

        if (
            rewardStatus === "out_of_stock" &&
            stock > 0
        ) {

            throwControllerError(
                "An out-of-stock reward must have zero stock",
                400
            );
        }

        // An expired reward cannot be created as active.

        if (
            rewardStatus === "active" &&
            normalizedExpiryDate !== null &&
            normalizedExpiryDate <= new Date()
        ) {

            throwControllerError(
                "An active reward must have a future expiry date",
                400
            );
        }


        // =====================================================
        // 13. CREATE REWARD
        // =====================================================

        const reward = await RewardModel.create({

            title: normalizedTitle,

            description: normalizedDescription,

            pointsRequired,

            voucherValue,

            voucherProvider: normalizedProvider,

            stock,

            expiryDate: normalizedExpiryDate,

            status: rewardStatus
        });


        // =====================================================
        // 14. VALIDATE CREATED REWARD
        // =====================================================

        if (
            !reward ||
            !isValidObjectId(reward._id)
        ) {

            throwControllerError(
                "Reward creation failed",
                500
            );
        }


        // =====================================================
        // 15. SUCCESS RESPONSE
        // =====================================================

        return res.status(201).json({

            message: "Reward created successfully",

            status: "success",

            data: {

                _id: reward._id,

                title: reward.title,

                description: reward.description,

                pointsRequired: reward.pointsRequired,

                voucherValue: reward.voucherValue,

                voucherProvider: reward.voucherProvider,

                stock: reward.stock,

                expiryDate: reward.expiryDate,

                status: reward.status,

                createdAt: reward.createdAt
            }
        });

    } catch (error) {

        // Mongoose schema validation error.

        if (error.name === "ValidationError") {

            return res.status(400).json({

                message: "Invalid reward data",

                status: "Failure",

                errors: Object.values(
                    error.errors
                ).map((validationError) => {

                    return validationError.message;
                })
            });
        }

        // Mongoose cast error.

        if (error.name === "CastError") {

            return res.status(400).json({

                message: "Invalid reward data",

                status: "Failure"
            });
        }

        return handleControllerError(
            res,
            error,
            "createRewardHandler"
        );
    }
}


// =============================================================
// EXPORT CONTROLLER HANDLERS
// =============================================================

module.exports = {

    getAllRewardHandler,

    getRewardHandler,

    getMyPointsHandler,

    getMyPointsHistoryHandler,  

    redeemRewardHandler,

    getMyRedemptionsHandler,

    getMyRedemptionHandler,

    createRewardHandler
};