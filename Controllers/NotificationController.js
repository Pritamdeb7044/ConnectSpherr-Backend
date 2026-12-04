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
// 1. CONFIGURATION
// ============================================================

const DEFAULT_PAGE = 1;

const DEFAULT_LIMIT = 10;

const MAX_LIMIT = 100;


const ACTIVITY_NOTIFICATION_TYPES = Object.freeze([

    "NEARBY_ACTIVITY",

    "ACTIVITY_JOINED",

    "ACTIVITY_COMPLETED"
]);


// ============================================================
// 2. HELPER: VALIDATE OBJECT ID
// ============================================================

function isValidObjectId(id) {

    return mongoose.isObjectIdOrHexString(id);
}


// ============================================================
// 3. HELPER: VALIDATE AUTHENTICATED USER
// ============================================================

function validateAuthenticatedUser(req, res) {

    const userId = req.user?._id;


    if (!userId) {

        res.status(401).json({

            message: "Unauthorized access",

            status: "Failure"
        });

        return null;
    }


    if (!isValidObjectId(userId)) {

        res.status(401).json({

            message: "Invalid authenticated user",

            status: "Failure"
        });

        return null;
    }


    return userId;
}


// ============================================================
// 4. HELPER: VALIDATE PAGINATION
// ============================================================

function validatePagination(query) {

    let page = DEFAULT_PAGE;

    let limit = DEFAULT_LIMIT;


    // --------------------------------------------------------
    // Validate page
    // --------------------------------------------------------

    if (query.page !== undefined) {

        if (

            typeof query.page !== "string" ||

            !/^\d+$/.test(query.page)

        ) {

            return {

                valid: false,

                message: "Page must be a positive integer"
            };
        }


        page = Number(query.page);


        if (

            !Number.isSafeInteger(page) ||

            page < 1

        ) {

            return {

                valid: false,

                message: "Page must be a positive integer"
            };
        }
    }


    // --------------------------------------------------------
    // Validate limit
    // --------------------------------------------------------

    if (query.limit !== undefined) {

        if (

            typeof query.limit !== "string" ||

            !/^\d+$/.test(query.limit)

        ) {

            return {

                valid: false,

                message: "Limit must be a positive integer"
            };
        }


        limit = Number(query.limit);


        if (

            !Number.isSafeInteger(limit) ||

            limit < 1

        ) {

            return {

                valid: false,

                message: "Limit must be a positive integer"
            };
        }


        if (limit > MAX_LIMIT) {

            return {

                valid: false,

                message: `Limit cannot exceed ${MAX_LIMIT}`
            };
        }
    }


    // --------------------------------------------------------
    // Calculate skip
    // --------------------------------------------------------

    const skip = (page - 1) * limit;


    if (!Number.isSafeInteger(skip)) {

        return {

            valid: false,

            message: "Invalid pagination values"
        };
    }


    return {

        valid: true,

        page,

        limit,

        skip
    };
}


// ============================================================
// 5. HELPER: CHECK NEW NOTIFICATION STATUS
// ============================================================

async function checkNewNotificationStatus(

    userId,

    lastNotificationSeenAt

) {

    const filter = {

        recipientId: userId
    };


    // --------------------------------------------------------
    // User has previously opened the notification panel
    // --------------------------------------------------------

    if (

        lastNotificationSeenAt !== null &&

        lastNotificationSeenAt !== undefined

    ) {

        const seenTimestamp =
            new Date(lastNotificationSeenAt);


        if (!Number.isFinite(seenTimestamp.getTime())) {

            throw new Error(
                "Invalid last notification seen timestamp"
            );
        }


        filter.createdAt = {

            $gt: seenTimestamp
        };
    }


    // --------------------------------------------------------
    // Check whether matching notifications exist
    // --------------------------------------------------------

    const notificationExists =
        await NotificationModel.exists(filter);


    return Boolean(notificationExists);
}


// ============================================================
// 6. HELPER: EMIT NOTIFICATIONS SEEN EVENT
// ============================================================

function emitNotificationsSeenEvent(

    userId,

    lastNotificationSeenAt

) {

    try {

        const emitted = emitToUser(

            userId,

            SOCKET_EVENTS.NOTIFICATION_SEEN,

            {

                status: "success",

                message: "Notifications marked as seen",

                data: {

                    lastNotificationSeenAt,

                    refreshNotificationStatus: true
                },

                timestamp: new Date().toISOString()
            }
        );


        if (!emitted) {

            console.warn(
                "Notification seen event could not be emitted"
            );
        }


        return emitted;


    } catch (error) {

        /*
            The user's seen timestamp has already been
            updated successfully.

            Socket delivery failure must not cause the
            REST API operation to fail.
        */

        console.error(

            "emitNotificationsSeenEvent error:",

            error?.name || "UnknownError"
        );


        return false;
    }
}


// ============================================================
// 7. GET MY NOTIFICATIONS HANDLER
// ============================================================

async function getMyNotificationsHandler(req, res) {

    try {

        // ====================================================
        // VALIDATE AUTHENTICATED USER
        // ====================================================

        const userId =
            validateAuthenticatedUser(req, res);


        if (!userId) {

            return;
        }


        // ====================================================
        // VALIDATE PAGINATION
        // ====================================================

        const pagination =
            validatePagination(req.query || {});


        if (!pagination.valid) {

            return res.status(400).json({

                message: pagination.message,

                status: "Failure"
            });
        }


        const {

            page,

            limit,

            skip

        } = pagination;


        // ====================================================
        // NOTIFICATION FILTER
        // ====================================================

        const notificationFilter = {

            recipientId: userId
        };


        // ====================================================
        // FETCH NOTIFICATIONS AND TOTAL COUNT
        // ====================================================

        const [

            totalNotifications,

            notifications

        ] = await Promise.all([

            NotificationModel.countDocuments(
                notificationFilter
            ),

            NotificationModel
                .find(notificationFilter)
                .select(
                    "_id senderId activityId type title message isRead createdAt updatedAt"
                )
                .sort({

                    createdAt: -1,

                    _id: -1
                })
                .skip(skip)
                .limit(limit)
                .lean()
        ]);


        // ====================================================
        // VALIDATE DATABASE RESPONSE
        // ====================================================

        if (

            !Array.isArray(notifications) ||

            !Number.isSafeInteger(totalNotifications) ||

            totalNotifications < 0

        ) {

            return res.status(500).json({

                message:
                    "Invalid notification data returned from database",

                status: "Failure"
            });
        }


        // ====================================================
        // CALCULATE PAGINATION INFORMATION
        // ====================================================

        const totalPages =
            totalNotifications === 0

                ? 0

                : Math.ceil(totalNotifications / limit);


        const hasNextPage =
            page < totalPages;


        const hasPreviousPage =
            page > 1 && totalPages > 0;


        // ====================================================
        // RETURN NOTIFICATIONS
        // ====================================================

        return res.status(200).json({

            message: "Notifications fetched successfully",

            status: "success",

            pagination: {

                page,

                limit,

                totalNotifications,

                totalPages,

                hasNextPage,

                hasPreviousPage
            },

            count: notifications.length,

            data: notifications
        });


    } catch (err) {

        console.error(

            "getMyNotificationsHandler error:",

            err?.name || "UnknownError"
        );


        // Mongoose validation error.

        if (err instanceof mongoose.Error.ValidationError) {

            return res.status(500).json({

                message: "Notification data validation failed",

                status: "Failure"
            });
        }


        // Mongoose cast error.

        if (err instanceof mongoose.Error.CastError) {

            return res.status(500).json({

                message: "Invalid notification data",

                status: "Failure"
            });
        }


        return res.status(500).json({

            message: "Internal server error",

            status: "Failure"
        });
    }
}


// ============================================================
// 8. NOTIFICATION STATUS HANDLER
// ============================================================

async function notificationStatusHandler(req, res) {

    try {

        // ====================================================
        // VALIDATE AUTHENTICATED USER
        // ====================================================

        const userId =
            validateAuthenticatedUser(req, res);


        if (!userId) {

            return;
        }


        // ====================================================
        // FETCH USER'S LAST NOTIFICATION SEEN TIMESTAMP
        // ====================================================

        const user = await UserModel
            .findById(userId)
            .select("_id lastNotificationSeenAt")
            .lean();


        if (!user) {

            return res.status(401).json({

                message: "User no longer exists",

                status: "Failure"
            });
        }


        // ====================================================
        // CHECK WHETHER NEW NOTIFICATIONS EXIST
        // ====================================================

        const hasNewNotifications =
            await checkNewNotificationStatus(

                userId,

                user.lastNotificationSeenAt
            );


        // ====================================================
        // RETURN NOTIFICATION STATUS
        // ====================================================

        return res.status(200).json({

            message:
                "Notification status fetched successfully",

            status: "Success",

            data: {

                hasNewNotifications
            }
        });


    } catch (err) {

        console.error(

            "notificationStatusHandler error:",

            err?.name || "UnknownError"
        );


        return res.status(500).json({

            message: "Internal server error.",

            status: "Failure"
        });
    }
}


// ============================================================
// 9. MARK NOTIFICATIONS SEEN HANDLER
// ============================================================

// PATCH /api/notification/seen

async function markNotificationsSeenHandler(req, res) {

    try {

        // ====================================================
        // VALIDATE AUTHENTICATED USER
        // ====================================================

        const userId =
            validateAuthenticatedUser(req, res);


        if (!userId) {

            return;
        }


        // ====================================================
        // GENERATE SERVER-SIDE TIMESTAMP
        // ====================================================

        /*
            Never accept lastNotificationSeenAt from
            the frontend.

            The backend determines the current time.
        */

        const currentTime = new Date();


        // ====================================================
        // UPDATE NOTIFICATION SEEN TIMESTAMP
        // ====================================================

        /*
            $max prevents an older concurrent request
            from overwriting a newer seen timestamp.
        */

        const updatedUser =
            await UserModel.findByIdAndUpdate(

                userId,

                {

                    $max: {

                        lastNotificationSeenAt: currentTime
                    }
                },

                {

                    new: true,

                    runValidators: true,

                    upsert: false
                }
            )
            .select("_id lastNotificationSeenAt")
            .lean();


        // ====================================================
        // VERIFY USER STILL EXISTS
        // ====================================================

        if (!updatedUser) {

            return res.status(401).json({

                message: "User no longer exists",

                status: "Failure"
            });
        }


        // ====================================================
        // VALIDATE UPDATED TIMESTAMP
        // ====================================================

        if (

            !(updatedUser.lastNotificationSeenAt instanceof Date) ||

            !Number.isFinite(
                updatedUser.lastNotificationSeenAt.getTime()
            )

        ) {

            console.error(
                "Invalid updated notification seen timestamp"
            );


            return res.status(500).json({

                message: "Internal server error.",

                status: "Failure"
            });
        }


        // ====================================================
        // EMIT REAL-TIME SEEN EVENT
        // ====================================================

        /*
            The timestamp has been successfully saved.

            Notify all connected devices belonging
            to this authenticated user.
        */

        emitNotificationsSeenEvent(

            userId,

            updatedUser.lastNotificationSeenAt
        );


        // ====================================================
        // RETURN SUCCESS RESPONSE
        // ====================================================

        return res.status(200).json({

            message: "Notifications marked as seen",

            status: "Success",

            data: {

                lastNotificationSeenAt:
                    updatedUser.lastNotificationSeenAt
            }
        });


    } catch (err) {

        console.error(

            "markNotificationsSeenHandler error:",

            err?.name || "UnknownError"
        );


        return res.status(500).json({

            message: "Internal server error.",

            status: "Failure"
        });
    }
}


// ============================================================
// 10. GET INDIVIDUAL NOTIFICATION HANDLER
// ============================================================

async function getNotificationHandler(req, res) {

    try {

        // ====================================================
        // VALIDATE AUTHENTICATED USER
        // ====================================================

        const userId =
            validateAuthenticatedUser(req, res);


        if (!userId) {

            return;
        }


        // ====================================================
        // EXTRACT NOTIFICATION ID
        // ====================================================

        const notificationId =
            req.params?.notificationId;


        // ====================================================
        // VALIDATE NOTIFICATION ID
        // ====================================================

        if (

            typeof notificationId !== "string" ||

            notificationId.trim() === ""

        ) {

            return res.status(400).json({

                message: "Notification ID is required",

                status: "Failure"
            });
        }


        if (!isValidObjectId(notificationId)) {

            return res.status(400).json({

                message: "Invalid notification ID",

                status: "Failure"
            });
        }


        // ====================================================
        // FETCH NOTIFICATION BELONGING TO AUTHENTICATED USER
        // ====================================================

        const notification =
            await NotificationModel.findOne({

                _id: notificationId,

                recipientId: userId
            })
            .select(

                "_id recipientId senderId activityId type title message isRead createdAt updatedAt"
            )
            .populate({

                path: "senderId",

                select: "_id name"
            })
            .populate({

                path: "activityId",

                select:
                    "_id title description location activityDate activityDuration status"
            })
            .lean();


        // ====================================================
        // NOTIFICATION NOT FOUND
        // ====================================================

        if (!notification) {

            return res.status(404).json({

                message: "Notification not found",

                status: "Failure"
            });
        }


        // ====================================================
        // VALIDATE NOTIFICATION DATA
        // ====================================================

        if (

            !notification._id ||

            !notification.recipientId ||

            typeof notification.type !== "string" ||

            notification.type.trim() === "" ||

            typeof notification.title !== "string" ||

            notification.title.trim() === "" ||

            typeof notification.message !== "string" ||

            notification.message.trim() === "" ||

            typeof notification.isRead !== "boolean" ||

            !notification.createdAt

        ) {

            console.error(
                "Invalid notification data returned from database"
            );


            return res.status(500).json({

                message: "Internal server error.",

                status: "Failure"
            });
        }


        // ====================================================
        // VERIFY NOTIFICATION OWNERSHIP
        // ====================================================

        if (

            notification.recipientId.toString() !==

            userId.toString()

        ) {

            console.error(
                "Notification ownership validation failed"
            );


            return res.status(500).json({

                message: "Internal server error.",

                status: "Failure"
            });
        }


        // ====================================================
        // CHECK ACTIVITY REFERENCE
        // ====================================================

        /*
            A notification may remain in the database
            after its associated activity is deleted.

            The notification itself is still valid.
        */

        const activityUnavailable =

            ACTIVITY_NOTIFICATION_TYPES.includes(
                notification.type
            ) &&

            !notification.activityId;


        // ====================================================
        // RETURN NOTIFICATION
        // ====================================================

        return res.status(200).json({

            message: "Notification fetched successfully",

            status: "success",

            data: {

                ...notification,

                activityUnavailable
            }
        });


    } catch (err) {

        console.error(

            "getNotificationHandler error:",

            err?.name || "UnknownError"
        );


        // Handle Mongoose cast errors.

        if (err instanceof mongoose.Error.CastError) {

            return res.status(400).json({

                message: "Invalid notification ID",

                status: "Failure"
            });
        }


        // Handle Mongoose validation errors.

        if (err instanceof mongoose.Error.ValidationError) {

            return res.status(500).json({

                message: "Internal server error.",

                status: "Failure"
            });
        }


        return res.status(500).json({

            message: "Internal server error.",

            status: "Failure"
        });
    }
}


// ============================================================
// 11. EXPORT NOTIFICATION CONTROLLER HANDLERS
// ============================================================

module.exports = {

    getMyNotificationsHandler,

    notificationStatusHandler,

    markNotificationsSeenHandler,

    getNotificationHandler
};