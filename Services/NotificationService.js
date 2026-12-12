const mongoose = require("mongoose");

const NotificationModel = require("../Models/NotificationModel");

const UserModel = require("../Models/UserModel");

const {
    emitToUser
} = require("../Socket/SocketServer");

const {
    SOCKET_EVENTS
} = require("../Socket/SocketEvents");


// ============================================================
// 1. NOTIFICATION CONFIGURATION
// ============================================================

const DEFAULT_NOTIFICATION_RADIUS = 500;

const MAX_NOTIFICATION_RADIUS = 5000;

const NOTIFICATION_BATCH_SIZE = 500;


const NEARBY_NOTIFICATION_RADIUS = Number(
    process.env.NEARBY_NOTIFICATION_RADIUS ??
    DEFAULT_NOTIFICATION_RADIUS
);


// Validate environment configuration.

if (
    !Number.isInteger(NEARBY_NOTIFICATION_RADIUS) ||
    NEARBY_NOTIFICATION_RADIUS <= 0 ||
    NEARBY_NOTIFICATION_RADIUS > MAX_NOTIFICATION_RADIUS
) {
    throw new Error(
        "NEARBY_NOTIFICATION_RADIUS must be an integer between 1 and 5000 metres"
    );
}


const NOTIFICATION_TYPES = Object.freeze({

    NEARBY_ACTIVITY: "NEARBY_ACTIVITY",

    ACTIVITY_JOINED: "ACTIVITY_JOINED",

    ACTIVITY_COMPLETED: "ACTIVITY_COMPLETED"
});


// ============================================================
// 2. VALIDATE OBJECT ID
// ============================================================

const isValidObjectId = (id) => {

    return mongoose.isObjectIdOrHexString(id);
};


// ============================================================
// 3. NORMALIZE OBJECT ID
// ============================================================

const normalizeObjectId = (id) => {

    if (!isValidObjectId(id)) {

        throw new Error("Invalid ObjectId");
    }

    return new mongoose.Types.ObjectId(id).toString();
};


// ============================================================
// 4. VALIDATE NON-EMPTY STRING
// ============================================================

const isNonEmptyString = (value) => {

    return (
        typeof value === "string" &&
        value.trim().length > 0
    );
};


// ============================================================
// 5. VALIDATE NOTIFICATION RADIUS
// ============================================================

const validateNotificationRadius = (radius) => {

    if (
        typeof radius !== "number" ||
        !Number.isFinite(radius) ||
        !Number.isInteger(radius)
    ) {

        throw new Error(
            "Notification radius must be a valid integer"
        );
    }

    if (
        radius <= 0 ||
        radius > MAX_NOTIFICATION_RADIUS
    ) {

        throw new Error(
            `Notification radius must be between 1 and ${MAX_NOTIFICATION_RADIUS} metres`
        );
    }

    return radius;
};


// ============================================================
// 6. VALIDATE ACTIVITY
// ============================================================

const validateActivity = (activity) => {

    if (
        !activity ||
        typeof activity !== "object" ||
        Array.isArray(activity) ||
        !isValidObjectId(activity._id)
    ) {

        throw new Error("Valid activity is required");
    }

    if (!isNonEmptyString(activity.title)) {

        throw new Error("Activity title is required");
    }
};


// ============================================================
// 7. VALIDATE ACTIVITY LOCATION
// ============================================================

const validateActivityLocation = (activity) => {

    if (
        !activity.location ||
        activity.location.type !== "Point"
    ) {

        throw new Error(
            "Activity location must be a valid GeoJSON Point"
        );
    }

    if (
        !Array.isArray(activity.location.coordinates) ||
        activity.location.coordinates.length !== 2
    ) {

        throw new Error(
            "Activity location must contain longitude and latitude"
        );
    }

    const [longitude, latitude] =
        activity.location.coordinates;


    // Validate coordinate types.

    if (
        typeof longitude !== "number" ||
        typeof latitude !== "number" ||
        !Number.isFinite(longitude) ||
        !Number.isFinite(latitude)
    ) {

        throw new Error(
            "Activity coordinates must contain valid numbers"
        );
    }


    // Validate coordinate ranges.

    if (
        longitude < -180 ||
        longitude > 180 ||
        latitude < -90 ||
        latitude > 90
    ) {

        throw new Error(
            "Invalid activity coordinates"
        );
    }

    return {
        longitude,
        latitude
    };
};


// ============================================================
// 8. VALIDATE NOTIFICATION
// ============================================================

const validateNotification = (notification) => {

    // Validate notification object.

    if (
        !notification ||
        typeof notification !== "object" ||
        Array.isArray(notification)
    ) {

        throw new Error("Invalid notification object");
    }


    // Validate recipient.

    if (!isValidObjectId(notification.recipientId)) {

        throw new Error(
            "Invalid notification recipient"
        );
    }


    // Validate optional sender.

    if (
        notification.senderId !== undefined &&
        notification.senderId !== null &&
        !isValidObjectId(notification.senderId)
    ) {

        throw new Error(
            "Invalid notification sender"
        );
    }


    // Validate notification type.

    if (
        !isNonEmptyString(notification.type) ||
        !Object.values(NOTIFICATION_TYPES)
            .includes(notification.type)
    ) {

        throw new Error("Invalid notification type");
    }


    // All notification types currently generated
    // by this service are activity-related.

    if (!isValidObjectId(notification.activityId)) {

        throw new Error(
            "Valid notification activity ID is required"
        );
    }


    // Validate notification title.

    if (
        !isNonEmptyString(notification.title) ||
        notification.title.trim().length < 3 ||
        notification.title.trim().length > 150
    ) {

        throw new Error(
            "Notification title must contain between 3 and 150 characters"
        );
    }


    // Validate notification message.

    if (
        !isNonEmptyString(notification.message) ||
        notification.message.trim().length < 3 ||
        notification.message.trim().length > 500
    ) {

        throw new Error(
            "Notification message must contain between 3 and 500 characters"
        );
    }
};


// ============================================================
// 9. FORMAT NOTIFICATION MESSAGE
// ============================================================

const formatNotificationMessage = (message) => {

    const normalizedMessage = message.trim();

    if (normalizedMessage.length <= 500) {

        return normalizedMessage;
    }

    return normalizedMessage.slice(0, 497) + "...";
};


// ============================================================
// 10. PREPARE REAL-TIME NOTIFICATION PAYLOAD
// ============================================================

const prepareNotificationPayload = (notification) => {

    if (
        !notification ||
        !isValidObjectId(notification._id) ||
        !isValidObjectId(notification.recipientId)
    ) {

        throw new Error(
            "Invalid persisted notification"
        );
    }


    /*
        Return only the fields required by the frontend.

        Never expose user coordinates, passwords,
        email addresses or internal database fields.
    */

    return {

        _id: notification._id.toString(),

        recipientId:
            notification.recipientId.toString(),

        senderId:
            notification.senderId
                ? notification.senderId.toString()
                : null,

        activityId:
            notification.activityId
                ? notification.activityId.toString()
                : null,

        type: notification.type,

        title: notification.title,

        message: notification.message,

        createdAt: notification.createdAt ?? null
    };
};


// ============================================================
// 11. EMIT REAL-TIME NOTIFICATION
// ============================================================

const emitNotificationToUser = (notification) => {

    try {

        const payload =
            prepareNotificationPayload(notification);


        // Emit only to the recipient's private room.

        const emitted = emitToUser(

            payload.recipientId,

            SOCKET_EVENTS.NOTIFICATION_NEW,

            payload
        );


        if (!emitted) {

            console.warn(
                "Real-time notification emission unavailable:",
                payload._id
            );

            return false;
        }

        return true;


    } catch (error) {

        /*
            The notification has already been persisted.

            Socket delivery failure must not cause
            the database operation to fail.
        */

        console.error(

            "emitNotificationToUser error:",

            error?.name || "UnknownError"
        );

        return false;
    }
};


// ============================================================
// 12. REQUEST NOTIFICATION SYNCHRONIZATION
// ============================================================

const requestNotificationSync = (recipientId) => {

    try {

        if (!isValidObjectId(recipientId)) {

            return false;
        }


        /*
            The frontend retrieves authoritative
            notification data from:

            GET /api/notification

            GET /api/notification/status
        */

        return emitToUser(

            recipientId,

            SOCKET_EVENTS.NOTIFICATION_SYNC_REQUIRED,

            {

                status: "success",

                message: "Notification data has changed",

                data: {

                    refreshNotifications: true,

                    refreshNotificationStatus: true
                },

                timestamp: new Date().toISOString()
            }
        );


    } catch (error) {

        console.error(

            "requestNotificationSync error:",

            error?.name || "UnknownError"
        );

        return false;
    }
};


// ============================================================
// 13. DELIVER PERSISTED NOTIFICATIONS
// ============================================================

const deliverNotifications = (notifications) => {

    if (
        !Array.isArray(notifications) ||
        notifications.length === 0
    ) {

        return;
    }


    const recipientIds = new Set();


    for (const notification of notifications) {

        try {

            if (
                !notification ||
                !isValidObjectId(notification.recipientId)
            ) {

                continue;
            }


            // Deliver individual notification.

            emitNotificationToUser(notification);


            // Collect unique recipients.

            recipientIds.add(

                normalizeObjectId(
                    notification.recipientId
                )
            );


        } catch (error) {

            console.error(

                "Notification delivery error:",

                error?.name || "UnknownError"
            );
        }
    }


    // Request synchronization once per recipient.

    for (const recipientId of recipientIds) {

        requestNotificationSync(recipientId);
    }
};


// ============================================================
// 14. CREATE SINGLE NOTIFICATION
// ============================================================

const createSingleNotification = async (notification) => {

    // Validate before database persistence.

    validateNotification(notification);


    // Save notification.

    const createdNotification =
        await NotificationModel.create(notification);


    // Emit only after successful persistence.

    deliverNotifications([
        createdNotification
    ]);


    return createdNotification;
};


// ============================================================
// 15. CREATE STANDARD NOTIFICATIONS IN BULK
// ============================================================

const createNotificationsInBulk = async (notifications) => {

    if (!Array.isArray(notifications)) {

        throw new Error(
            "Notifications must be provided as an array"
        );
    }

    if (notifications.length === 0) {

        return [];
    }


    // Validate all notifications.

    for (const notification of notifications) {

        validateNotification(notification);
    }


    /*
        Preserve transactional insertion for standard
        notification batches, such as activity completion.
    */

    let session;

    let createdNotifications = [];


    try {

        session = await mongoose.startSession();


        await session.withTransaction(async () => {

            createdNotifications =
                await NotificationModel.insertMany(

                    notifications,

                    {

                        ordered: true,

                        session
                    }
                );
        });


    } finally {

        if (session) {

            await session.endSession();
        }
    }


    /*
        Never emit inside withTransaction().

        MongoDB may retry the transaction callback.
    */

    deliverNotifications(createdNotifications);


    return createdNotifications;
};


// ============================================================
// 16. IDENTIFY NEARBY NOTIFICATION DUPLICATE ERROR
// ============================================================

const isNearbyDuplicateError = (error) => {

    if (error?.code !== 11000) {

        return false;
    }


    // Identify the specific unique compound index.

    const keyPattern = error.keyPattern;


    if (
        keyPattern &&
        keyPattern.recipientId === 1 &&
        keyPattern.activityId === 1 &&
        keyPattern.type === 1
    ) {

        return true;
    }


    return (
        typeof error.message === "string" &&
        error.message.includes(
            "unique_nearby_activity_notification"
        )
    );
};


// ============================================================
// 17. CREATE NEARBY NOTIFICATIONS SAFELY
// ============================================================

const createNearbyNotificationsInBulk = async (
    notifications
) => {

    if (!Array.isArray(notifications)) {

        throw new Error(
            "Notifications must be provided as an array"
        );
    }

    if (notifications.length === 0) {

        return [];
    }


    // ========================================================
    // VALIDATE AND PREPARE UNIQUE NOTIFICATIONS
    // ========================================================

    const uniqueNotifications = new Map();


    for (const notification of notifications) {

        validateNotification(notification);


        if (
            notification.type !==
            NOTIFICATION_TYPES.NEARBY_ACTIVITY
        ) {

            throw new Error(
                "Only nearby activity notifications are supported"
            );
        }


        const recipientId =
            normalizeObjectId(notification.recipientId);

        const activityId =
            normalizeObjectId(notification.activityId);


        const uniqueKey =
            `${recipientId}:${activityId}:${notification.type}`;


        if (!uniqueNotifications.has(uniqueKey)) {

            uniqueNotifications.set(
                uniqueKey,
                notification
            );
        }
    }


    const preparedNotifications = Array.from(
        uniqueNotifications.values()
    );


    const createdNotifications = [];

    const failedNotifications = [];


    // ========================================================
    // PROCESS NOTIFICATIONS IN BATCHES
    // ========================================================

    for (
        let index = 0;
        index < preparedNotifications.length;
        index += NOTIFICATION_BATCH_SIZE
    ) {

        const batch = preparedNotifications.slice(

            index,

            index + NOTIFICATION_BATCH_SIZE
        );


        /*
            Assign a unique ID to each candidate document.

            After the bulk operation, these IDs allow us
            to identify which notifications were actually
            inserted by this invocation.
        */

        const documents = batch.map(notification => {

            return new NotificationModel({

                ...notification,

                _id: new mongoose.Types.ObjectId()
            });
        });


        // Validate Mongoose documents before bulkWrite.

        await Promise.all(

            documents.map(document => document.validate())
        );


        // ====================================================
        // PREPARE IDEMPOTENT UPSERT OPERATIONS
        // ====================================================

        const operations = documents.map(document => {

            return {

                updateOne: {

                    filter: {

                        recipientId: document.recipientId,

                        activityId: document.activityId,

                        type:
                            NOTIFICATION_TYPES.NEARBY_ACTIVITY
                    },

                    update: {

                        $setOnInsert: document.toObject()
                    },

                    upsert: true,

                    setDefaultsOnInsert: false
                }
            };
        });


        let bulkError = null;


        // ====================================================
        // EXECUTE UNORDERED BULK UPSERT
        // ====================================================

        try {

            await NotificationModel.bulkWrite(

                operations,

                {

                    ordered: false
                }
            );


        } catch (error) {

            bulkError = error;
        }


        // ====================================================
        // HANDLE CONCURRENT DUPLICATE INSERTIONS
        // ====================================================

        if (bulkError) {

            const writeErrors = Array.isArray(
                bulkError.writeErrors
            )
                ? bulkError.writeErrors
                : [];


            /*
                An unordered bulk operation can partially
                succeed.

                Ignore only duplicate-key errors caused by
                the nearby notification unique index.

                Other database errors must remain visible.
            */

            const onlyNearbyDuplicates =

                writeErrors.length > 0 &&

                writeErrors.every(writeError => {

                    const details =
                        writeError.err || writeError;

                    return isNearbyDuplicateError({

                        code:
                            details.code ??
                            writeError.code,

                        keyPattern:
                            details.keyPattern ??
                            details.errInfo?.keyPattern,

                        message:
                            details.errmsg ??
                            details.message ??
                            writeError.errmsg ??
                            writeError.message
                    });
                });


            const hasWriteConcernError = Boolean(

                bulkError.writeConcernError ||

                bulkError.writeConcernErrors?.length ||

                bulkError.result?.getWriteConcernError?.()
            );


            if (
                !onlyNearbyDuplicates ||
                hasWriteConcernError
            ) {

                failedNotifications.push(bulkError);
            }
        }


        // ====================================================
        // RETRIEVE ONLY NEWLY INSERTED NOTIFICATIONS
        // ====================================================

        const candidateIds = documents.map(

            document => document._id
        );


        const persistedNotifications =
            await NotificationModel.find({

                _id: {

                    $in: candidateIds
                }

            })
                .read("primary")
                .lean();


        // ====================================================
        // DELIVER ONLY NEWLY PERSISTED NOTIFICATIONS
        // ====================================================

        if (persistedNotifications.length > 0) {

            createdNotifications.push(
                ...persistedNotifications
            );

            deliverNotifications(
                persistedNotifications
            );
        }


        /*
            Stop processing further batches if an
            unexpected database error has occurred.

            Successfully persisted notifications have
            already been delivered.
        */

        if (failedNotifications.length > 0) {

            break;
        }
    }


    // ========================================================
    // REPORT UNEXPECTED DATABASE FAILURES
    // ========================================================

    if (failedNotifications.length > 0) {

        const error = new Error(

            "Nearby notification creation partially failed"
        );

        error.code = "NEARBY_NOTIFICATION_BATCH_FAILED";

        error.notificationsCreated =
            createdNotifications.length;

        error.cause = failedNotifications[0];

        throw error;
    }


    return createdNotifications;
};


// ============================================================
// 18. FIND NEARBY NOTIFICATION RECIPIENTS
// ============================================================

const findNearbyNotificationRecipients = async ({

    longitude,

    latitude,

    creatorId,

    radius

}) => {

    const nearbyUsers = await UserModel.find({

        // ====================================================
        // EXCLUDE ACTIVITY CREATOR
        // ====================================================

        _id: {

            $ne: creatorId
        },


        // ====================================================
        // RESPECT USER NOTIFICATION PREFERENCES
        // ====================================================

        /*
            Existing users without this preference
            remain eligible for backward compatibility.
        */

        "notificationPreferences.nearbyActivities": {

            $ne: false
        },


        // ====================================================
        // GEOSPATIAL RECIPIENT DISCOVERY
        // ====================================================

        location: {

            $near: {

                $geometry: {

                    type: "Point",

                    coordinates: [

                        longitude,

                        latitude
                    ]
                },

                $maxDistance: radius
            }
        }

    })
        .select("_id")
        .lean();


    if (!Array.isArray(nearbyUsers)) {

        throw new Error(
            "Invalid nearby users result"
        );
    }


    return nearbyUsers;
};


// ============================================================
// 19. CREATE NEARBY ACTIVITY NOTIFICATIONS
// ============================================================

const createNearbyActivityNotifications = async ({

    activity,

    creatorId,

    radius = NEARBY_NOTIFICATION_RADIUS

}) => {

    // ========================================================
    // VALIDATE ACTIVITY
    // ========================================================

    validateActivity(activity);


    // ========================================================
    // VALIDATE NOTIFICATION RADIUS
    // ========================================================

    const notificationRadius =
        validateNotificationRadius(radius);


    // ========================================================
    // VALIDATE ACTIVITY LOCATION
    // ========================================================

    const {

        longitude,

        latitude

    } = validateActivityLocation(activity);


    // ========================================================
    // VALIDATE ACTIVITY CREATOR
    // ========================================================

    if (!isValidObjectId(creatorId)) {

        throw new Error(
            "Invalid activity creator"
        );
    }


    const normalizedCreatorId =
        normalizeObjectId(creatorId);


    if (activity.createdBy !== undefined) {

        if (!isValidObjectId(activity.createdBy)) {

            throw new Error(
                "Invalid activity creator"
            );
        }


        if (
            normalizeObjectId(activity.createdBy) !==
            normalizedCreatorId
        ) {

            throw new Error(
                "Activity creator mismatch"
            );
        }
    }


    // ========================================================
    // FIND ELIGIBLE NEARBY USERS
    // ========================================================

    const nearbyUsers =
        await findNearbyNotificationRecipients({

            longitude,

            latitude,

            creatorId: normalizedCreatorId,

            radius: notificationRadius
        });


    // ========================================================
    // NO NEARBY USERS
    // ========================================================

    if (nearbyUsers.length === 0) {

        return {

            notificationsCreated: 0,

            nearbyUsersFound: 0,

            duplicatesSkipped: 0,

            notificationRadius
        };
    }


    // ========================================================
    // PREPARE NOTIFICATION MESSAGE
    // ========================================================

    const message = formatNotificationMessage(

        `"${activity.title}" is happening near you. Discover the activity and join before registration closes.`
    );


    // ========================================================
    // PREPARE NOTIFICATION DOCUMENTS
    // ========================================================

    const notifications = nearbyUsers.map(user => {

        return {

            recipientId: user._id,

            senderId: normalizedCreatorId,

            activityId: activity._id,

            type:
                NOTIFICATION_TYPES.NEARBY_ACTIVITY,

            title: "New activity nearby",

            message
        };
    });


    // ========================================================
    // SAVE AND DELIVER NOTIFICATIONS
    // ========================================================

    const createdNotifications =
        await createNearbyNotificationsInBulk(
            notifications
        );


    // ========================================================
    // RETURN NOTIFICATION SUMMARY
    // ========================================================

    return {

        notificationsCreated:
            createdNotifications.length,

        nearbyUsersFound:
            nearbyUsers.length,

        duplicatesSkipped:

            nearbyUsers.length -
            createdNotifications.length,

        notificationRadius
    };
};


// ============================================================
// 20. CREATE ACTIVITY JOINED NOTIFICATION
// ============================================================

const createActivityJoinedNotification = async ({

    activity,

    joiningUser

}) => {

    // ========================================================
    // VALIDATE ACTIVITY
    // ========================================================

    validateActivity(activity);


    if (!isValidObjectId(activity.createdBy)) {

        throw new Error(
            "Invalid activity creator"
        );
    }


    // ========================================================
    // VALIDATE JOINING USER
    // ========================================================

    if (
        !joiningUser ||
        !isValidObjectId(joiningUser._id)
    ) {

        throw new Error(
            "Valid joining user is required"
        );
    }


    if (!isNonEmptyString(joiningUser.name)) {

        throw new Error(
            "Joining user name is required"
        );
    }


    // ========================================================
    // PREVENT SELF-NOTIFICATION
    // ========================================================

    if (
        normalizeObjectId(activity.createdBy) ===
        normalizeObjectId(joiningUser._id)
    ) {

        return {

            notificationCreated: false,

            reason:
                "Activity creator cannot notify themselves"
        };
    }


    // ========================================================
    // PREPARE NOTIFICATION
    // ========================================================

    const notificationData = {

        recipientId: activity.createdBy,

        senderId: joiningUser._id,

        activityId: activity._id,

        type:
            NOTIFICATION_TYPES.ACTIVITY_JOINED,

        title: "New participant joined",

        message: formatNotificationMessage(

            `${joiningUser.name} joined your activity "${activity.title}".`
        )
    };


    // ========================================================
    // SAVE AND DELIVER NOTIFICATION
    // ========================================================

    const notification =
        await createSingleNotification(
            notificationData
        );


    return {

        notificationCreated: true,

        notification
    };
};


// ============================================================
// 21. CREATE ACTIVITY COMPLETED NOTIFICATIONS
// ============================================================

const createActivityCompletedNotifications = async ({

    activity,

    participants

}) => {

    // ========================================================
    // VALIDATE ACTIVITY
    // ========================================================

    validateActivity(activity);


    if (!isValidObjectId(activity.createdBy)) {

        throw new Error(
            "Invalid activity creator"
        );
    }


    // ========================================================
    // VALIDATE PARTICIPANTS
    // ========================================================

    if (!Array.isArray(participants)) {

        throw new Error(

            "Participants must be provided as an array"
        );
    }


    if (participants.length === 0) {

        return {

            notificationsCreated: 0
        };
    }


    // ========================================================
    // EXTRACT UNIQUE PARTICIPANT IDS
    // ========================================================

    const participantIds = new Set();


    const creatorId =
        normalizeObjectId(activity.createdBy);


    for (const participant of participants) {

        let participantId;


        /*
            Supported participant formats:

            1. MongoDB ObjectId
            2. String ObjectId
            3. Participation document
            4. Plain object containing userId
        */

        if (
            participant &&
            typeof participant === "object" &&
            participant.userId !== undefined
        ) {

            participantId = participant.userId;

        } else {

            participantId = participant;
        }


        if (!isValidObjectId(participantId)) {

            throw new Error(
                "Invalid participant user ID"
            );
        }


        const normalizedParticipantId =
            normalizeObjectId(participantId);


        // Exclude activity creator.

        if (normalizedParticipantId === creatorId) {

            continue;
        }


        // Prevent duplicate recipients.

        participantIds.add(
            normalizedParticipantId
        );
    }


    // ========================================================
    // NO ELIGIBLE RECIPIENTS
    // ========================================================

    if (participantIds.size === 0) {

        return {

            notificationsCreated: 0
        };
    }


    // ========================================================
    // PREPARE NOTIFICATION MESSAGE
    // ========================================================

    const message = formatNotificationMessage(

        `The activity "${activity.title}" has been completed.`
    );


    // ========================================================
    // PREPARE NOTIFICATION DOCUMENTS
    // ========================================================

    const notifications =
        Array.from(participantIds).map(participantId => {

            return {

                recipientId: participantId,

                senderId: activity.createdBy,

                activityId: activity._id,

                type:
                    NOTIFICATION_TYPES.ACTIVITY_COMPLETED,

                title: "Activity completed",

                message
            };
        });


    // ========================================================
    // SAVE AND DELIVER NOTIFICATIONS
    // ========================================================

    const createdNotifications =
        await createNotificationsInBulk(
            notifications
        );


    return {

        notificationsCreated:
            createdNotifications.length
    };
};


// ============================================================
// 22. EXPORT NOTIFICATION SERVICE FUNCTIONS
// ============================================================

module.exports = {

    createNearbyActivityNotifications,

    createActivityJoinedNotification,

    createActivityCompletedNotifications
};