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

const NEARBY_NOTIFICATION_RADIUS = 500;


const NOTIFICATION_TYPES = Object.freeze({

    NEARBY_ACTIVITY: "NEARBY_ACTIVITY",

    ACTIVITY_JOINED: "ACTIVITY_JOINED",

    ACTIVITY_COMPLETED: "ACTIVITY_COMPLETED"
});


// ============================================================
// 2. HELPER: VALIDATE OBJECT ID
// ============================================================

const isValidObjectId = (id) => {

    return mongoose.isObjectIdOrHexString(id);
};


// ============================================================
// 3. HELPER: NORMALIZE OBJECT ID
// ============================================================

const normalizeObjectId = (id) => {

    if (!isValidObjectId(id)) {

        throw new Error("Invalid ObjectId");
    }

    return new mongoose.Types.ObjectId(id).toString();
};


// ============================================================
// 4. HELPER: VALIDATE NON-EMPTY STRING
// ============================================================

const isNonEmptyString = (value) => {

    return (

        typeof value === "string" &&

        value.trim().length > 0
    );
};


// ============================================================
// 5. HELPER: VALIDATE ACTIVITY
// ============================================================

const validateActivity = (activity) => {

    if (
        !activity ||
        typeof activity !== "object" ||
        !isValidObjectId(activity._id)
    ) {

        throw new Error("Valid activity is required");
    }


    if (!isNonEmptyString(activity.title)) {

        throw new Error("Activity title is required");
    }
};


// ============================================================
// 6. HELPER: VALIDATE NOTIFICATION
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

        throw new Error("Invalid notification recipient");
    }


    // Validate optional sender.

    if (
        notification.senderId !== undefined &&
        notification.senderId !== null &&
        !isValidObjectId(notification.senderId)
    ) {

        throw new Error("Invalid notification sender");
    }


    // Validate optional activity.

    if (
        notification.activityId !== undefined &&
        notification.activityId !== null &&
        !isValidObjectId(notification.activityId)
    ) {

        throw new Error("Invalid notification activity");
    }


    // Validate notification type.

    if (
        !isNonEmptyString(notification.type) ||
        !Object.values(NOTIFICATION_TYPES)
            .includes(notification.type)
    ) {

        throw new Error("Invalid notification type");
    }


    // Validate notification title.

    if (!isNonEmptyString(notification.title)) {

        throw new Error("Notification title is required");
    }


    // Validate notification message.

    if (!isNonEmptyString(notification.message)) {

        throw new Error("Notification message is required");
    }
};


// ============================================================
// 7. HELPER: PREPARE REAL-TIME NOTIFICATION PAYLOAD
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
        Return only fields required by the frontend.

        Do not expose the entire MongoDB document or
        unnecessary internal database fields.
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

        isRead: notification.isRead === true,

        createdAt: notification.createdAt ?? null
    };
};


// ============================================================
// 8. HELPER: EMIT REAL-TIME NOTIFICATION
// ============================================================

const emitNotificationToUser = (notification) => {

    try {

        // Prepare safe notification payload.

        const payload =
            prepareNotificationPayload(notification);


        // Emit notification to recipient's private room.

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
            IMPORTANT:

            The notification has already been saved.

            A Socket.IO failure must not delete the
            notification or cause the database operation
            to be reported as unsuccessful.
        */

        console.error(

            "emitNotificationToUser error:",

            error?.name || "UnknownError"
        );


        return false;
    }
};


// ============================================================
// 9. HELPER: REQUEST NOTIFICATION SYNCHRONIZATION
// ============================================================

const requestNotificationSync = (recipientId) => {

    try {

        if (!isValidObjectId(recipientId)) {

            return false;
        }


        /*
            The frontend will retrieve the authoritative
            unread count from the existing REST API.

            This avoids duplicating unread-count logic
            or introducing inconsistent notification state.
        */

        return emitToUser(

            recipientId,

            SOCKET_EVENTS.NOTIFICATION_SYNC_REQUIRED,

            {

                status: "success",

                message:
                    "Notification data has changed",

                data: {

                    refreshNotifications: true,

                    refreshUnreadCount: true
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
// 10. HELPER: DELIVER PERSISTED NOTIFICATIONS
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

            /*
                Failure for one recipient must not
                prevent delivery to other recipients.
            */

            console.error(

                "Notification delivery error:",

                error?.name || "UnknownError"
            );
        }
    }


    /*
        Request synchronization only once per recipient
        for the current notification batch.
    */

    for (const recipientId of recipientIds) {

        requestNotificationSync(recipientId);
    }
};


// ============================================================
// 11. HELPER: CREATE SINGLE NOTIFICATION
// ============================================================

const createSingleNotification = async (notification) => {

    // Validate notification before saving.

    validateNotification(notification);


    // Save notification in MongoDB.

    const createdNotification =
        await NotificationModel.create(notification);


    /*
        Real-time delivery must occur only after
        successful database persistence.
    */

    deliverNotifications([
        createdNotification
    ]);


    return createdNotification;
};


// ============================================================
// 12. HELPER: CREATE NOTIFICATIONS IN BULK
// ============================================================

const createNotificationsInBulk = async (notifications) => {

    // Validate notification array.

    if (!Array.isArray(notifications)) {

        throw new Error(
            "Notifications must be provided as an array"
        );
    }


    if (notifications.length === 0) {

        return [];
    }


    // Validate every notification.

    for (const notification of notifications) {

        validateNotification(notification);
    }


    /*
        A transaction ensures that this notification
        batch is either fully committed or rolled back.

        This avoids emitting notifications for a partially
        successful bulk insertion.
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

                        session: session
                    }
                );
        });


    } finally {

        if (session) {

            await session.endSession();
        }
    }


    /*
        IMPORTANT:

        Socket events must never be emitted inside
        withTransaction().

        MongoDB may retry the transaction callback.

        Emitting inside it could generate duplicate
        events or expose uncommitted notifications.
    */

    deliverNotifications(createdNotifications);


    return createdNotifications;
};


// ============================================================
// 13. NEARBY ACTIVITY NOTIFICATIONS
// ============================================================

const createNearbyActivityNotifications = async ({

    activity,

    creatorId

}) => {

    // ========================================================
    // VALIDATE ACTIVITY
    // ========================================================

    validateActivity(activity);


    // ========================================================
    // VALIDATE ACTIVITY LOCATION
    // ========================================================

    if (!activity.location) {

        throw new Error(
            "Activity location is required"
        );
    }


    if (activity.location.type !== "Point") {

        throw new Error(
            "Activity location must be a GeoJSON Point"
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


    // ========================================================
    // VALIDATE CREATOR
    // ========================================================

    if (!isValidObjectId(creatorId)) {

        throw new Error(
            "Invalid activity creator"
        );
    }


    /*
        If activity.createdBy is available, verify that
        the supplied creator matches the actual creator.
    */

    if (activity.createdBy !== undefined) {

        if (!isValidObjectId(activity.createdBy)) {

            throw new Error(
                "Invalid activity creator"
            );
        }


        if (

            normalizeObjectId(activity.createdBy) !==

            normalizeObjectId(creatorId)

        ) {

            throw new Error(
                "Activity creator mismatch"
            );
        }
    }


    // ========================================================
    // FIND USERS WITHIN 500 METRES
    // ========================================================

    const nearbyUsers = await UserModel.find({

        // Exclude activity creator.

        _id: {

            $ne: creatorId
        },


        // MongoDB geospatial query.

        location: {

            $near: {

                $geometry: {

                    type: "Point",

                    coordinates: [

                        longitude,

                        latitude
                    ]
                },

                $maxDistance:
                    NEARBY_NOTIFICATION_RADIUS
            }
        }

    })
        .select("_id")
        .lean();


    // ========================================================
    // VALIDATE DATABASE RESULT
    // ========================================================

    if (!Array.isArray(nearbyUsers)) {

        throw new Error(
            "Invalid nearby users result"
        );
    }


    // ========================================================
    // NO NEARBY USERS
    // ========================================================

    if (nearbyUsers.length === 0) {

        return {

            notificationsCreated: 0,

            nearbyUsersFound: 0
        };
    }


    // ========================================================
    // PREPARE NOTIFICATION DOCUMENTS
    // ========================================================

    const notifications = nearbyUsers.map((user) => {

        return {

            recipientId: user._id,

            senderId: creatorId,

            activityId: activity._id,

            type:
                NOTIFICATION_TYPES.NEARBY_ACTIVITY,

            title: "New activity nearby",

            message:
                `"${activity.title}" is happening near you.`
        };
    });


    // ========================================================
    // SAVE AND DELIVER NOTIFICATIONS
    // ========================================================

    const createdNotifications =
        await createNotificationsInBulk(
            notifications
        );


    // ========================================================
    // RETURN EXISTING RESPONSE STRUCTURE
    // ========================================================

    return {

        notificationsCreated:
            createdNotifications.length,

        nearbyUsersFound:
            nearbyUsers.length
    };
};


// ============================================================
// 14. ACTIVITY JOINED NOTIFICATION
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

        message:
            `${joiningUser.name} joined your activity "${activity.title}".`
    };


    // ========================================================
    // SAVE AND DELIVER NOTIFICATION
    // ========================================================

    const notification =
        await createSingleNotification(
            notificationData
        );


    // ========================================================
    // RETURN EXISTING RESPONSE STRUCTURE
    // ========================================================

    return {

        notificationCreated: true,

        notification
    };
};


// ============================================================
// 15. ACTIVITY COMPLETED NOTIFICATIONS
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
    // VALIDATE PARTICIPANTS ARRAY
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
    // EXTRACT UNIQUE PARTICIPANT USER IDS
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


        // Validate participant ID.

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


        // Set automatically removes duplicate IDs.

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
    // PREPARE NOTIFICATION DOCUMENTS
    // ========================================================

    const notifications =
        Array.from(participantIds).map((participantId) => {

            return {

                recipientId: participantId,

                senderId: activity.createdBy,

                activityId: activity._id,

                type:
                    NOTIFICATION_TYPES.ACTIVITY_COMPLETED,

                title: "Activity completed",

                message:
                    `The activity "${activity.title}" has been completed.`
            };
        });


    // ========================================================
    // SAVE AND DELIVER NOTIFICATIONS
    // ========================================================

    const createdNotifications =
        await createNotificationsInBulk(
            notifications
        );


    // ========================================================
    // RETURN EXISTING RESPONSE STRUCTURE
    // ========================================================

    return {

        notificationsCreated:
            createdNotifications.length
    };
};


// 16. EXPORT NOTIFICATION SERVICE FUNCTIONS
// ============================================================

module.exports = {

    createNearbyActivityNotifications,

    createActivityJoinedNotification,

    createActivityCompletedNotifications
};