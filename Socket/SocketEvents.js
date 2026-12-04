const mongoose = require("mongoose");

const UserModel = require("../Models/UserModel");


// ============================================================
// 1. SOCKET EVENT CONSTANTS
// ============================================================

const SOCKET_EVENTS = Object.freeze({

    // Connection events
    SOCKET_READY: "socket:ready",
    SOCKET_PING: "socket:ping",
    SOCKET_PONG: "socket:pong",
    SOCKET_ERROR: "socket:error",

    // Location events
    LOCATION_UPDATE: "location:update",
    LOCATION_UPDATED: "location:updated",

    // Notification events
    NOTIFICATION_NEW: "notification:new",
    NOTIFICATION_READ: "notification:read",
    NOTIFICATION_ALL_READ: "notification:all-read",
    NOTIFICATION_DELETED: "notification:deleted",
    NOTIFICATION_UNREAD_COUNT: "notification:unread-count",
    NOTIFICATION_SYNC: "notification:sync",
    NOTIFICATION_SYNC_REQUIRED: "notification:sync-required",

    // Session events
    SESSION_EXPIRED: "session:expired",
    SESSION_TERMINATED: "session:terminated"
});


// ============================================================
// 2. EVENT RATE LIMIT CONFIGURATION
// ============================================================

const RATE_LIMITS = Object.freeze({

    [SOCKET_EVENTS.LOCATION_UPDATE]: {
        maxRequests: 6,
        windowMs: 60 * 1000
    },

    [SOCKET_EVENTS.NOTIFICATION_SYNC]: {
        maxRequests: 5,
        windowMs: 60 * 1000
    },

    [SOCKET_EVENTS.SOCKET_PING]: {
        maxRequests: 10,
        windowMs: 60 * 1000
    }
});


// Minimum interval between successful location update attempts.

const LOCATION_UPDATE_INTERVAL = 10 * 1000;


// Prevent duplicate event registration.

const registeredSockets = new WeakSet();


// ============================================================
// 3. CREATE CUSTOM SOCKET EVENT ERROR
// ============================================================

function createSocketEventError(
    message,
    code,
    status = 400,
    details = null
) {

    const error = new Error(message);

    error.code = code;

    error.status = status;

    error.details = details;

    return error;
}


// ============================================================
// 4. SEND SUCCESS RESPONSE
// ============================================================

function sendSuccessResponse(
    socket,
    eventName,
    message,
    data,
    acknowledgement
) {

    const response = {

        status: "success",

        message: message,

        data: data,

        timestamp: new Date().toISOString()
    };


    if (typeof acknowledgement === "function") {

        acknowledgement(response);

    } else {

        socket.emit(eventName, response);
    }
}


// ============================================================
// 5. SEND ERROR RESPONSE
// ============================================================

function sendErrorResponse(
    socket,
    eventName,
    error,
    acknowledgement
) {

    const response = {

        status: "failure",

        event: eventName,

        code: error.code,

        statusCode: error.status,

        message: error.message,

        details: error.details || null,

        timestamp: new Date().toISOString()
    };


    if (typeof acknowledgement === "function") {

        acknowledgement(response);

    } else {

        socket.emit(
            SOCKET_EVENTS.SOCKET_ERROR,
            response
        );
    }
}


// ============================================================
// 6. VALIDATE AUTHENTICATED SOCKET
// ============================================================

function validateAuthenticatedSocket(socket) {

    if (!socket || !socket.connected) {

        throw createSocketEventError(

            "Socket connection is unavailable",

            "SOCKET_DISCONNECTED",

            401
        );
    }


    // Extract authenticated user ID.

    const userId = socket.data?.userId;


    // Validate user ID.

    if (
        typeof userId !== "string" ||
        !mongoose.isObjectIdOrHexString(userId)
    ) {

        throw createSocketEventError(

            "Unauthorized socket connection",

            "UNAUTHORIZED_SOCKET",

            401
        );
    }


    // Validate JWT expiration.

    const tokenExpiresAt = socket.data?.tokenExpiresAt;


    /*
        Tokens without an expiration claim are temporarily
        supported for compatibility with SocketAuthMiddleware.
    */

    if (
        tokenExpiresAt !== null &&
        tokenExpiresAt !== undefined
    ) {

        if (
            !Number.isFinite(tokenExpiresAt) ||
            tokenExpiresAt <= Date.now()
        ) {

            throw createSocketEventError(

                "Your session has expired. Please log in again",

                "TOKEN_EXPIRED",

                401
            );
        }
    }


    return userId;
}


// ============================================================
// 7. CHECK SOCKET EVENT RATE LIMIT
// ============================================================

function checkEventRateLimit(socket, eventName) {

    const configuration = RATE_LIMITS[eventName];


    if (!configuration) {

        return;
    }


    // Initialize rate limit storage for this socket.

    if (!socket.data.eventRateLimits) {

        socket.data.eventRateLimits = Object.create(null);
    }


    const currentTime = Date.now();


    let eventState =
        socket.data.eventRateLimits[eventName];


    // Create or reset the rate limit window.

    if (
        !eventState ||
        currentTime - eventState.windowStartedAt >=
            configuration.windowMs
    ) {

        eventState = {

            requestCount: 0,

            windowStartedAt: currentTime
        };


        socket.data.eventRateLimits[eventName] =
            eventState;
    }


    // Check maximum permitted requests.

    if (
        eventState.requestCount >=
        configuration.maxRequests
    ) {

        const retryAfterMs = Math.max(

            0,

            configuration.windowMs -
                (
                    currentTime -
                    eventState.windowStartedAt
                )
        );


        throw createSocketEventError(

            "Too many requests. Please try again later",

            "RATE_LIMIT_EXCEEDED",

            429,

            {
                retryAfter: Math.ceil(
                    retryAfterMs / 1000
                )
            }
        );
    }


    // Count this request.

    eventState.requestCount += 1;
}


// ============================================================
// 8. VALIDATE LOCATION PAYLOAD
// ============================================================

function validateLocationPayload(payload) {

    // Payload must be a valid object.

    if (
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload)
    ) {

        throw createSocketEventError(

            "Invalid location payload",

            "INVALID_LOCATION_PAYLOAD"
        );
    }


    // Reject unsupported fields.

    const allowedFields = new Set([

        "longitude",

        "latitude",

        "accuracy"
    ]);


    const invalidFields = Object.keys(payload)
        .filter(field => !allowedFields.has(field));


    if (invalidFields.length > 0) {

        throw createSocketEventError(

            "Unsupported location fields provided",

            "INVALID_LOCATION_FIELDS"
        );
    }


    const {
        longitude,
        latitude,
        accuracy
    } = payload;


    // ========================================================
    // LONGITUDE VALIDATION
    // ========================================================

    if (
        longitude === undefined ||
        longitude === null
    ) {

        throw createSocketEventError(

            "Longitude is required",

            "LONGITUDE_REQUIRED"
        );
    }


    if (
        typeof longitude !== "number" ||
        !Number.isFinite(longitude)
    ) {

        throw createSocketEventError(

            "Longitude must be a valid number",

            "INVALID_LONGITUDE"
        );
    }


    if (
        longitude < -180 ||
        longitude > 180
    ) {

        throw createSocketEventError(

            "Longitude must be between -180 and 180",

            "LONGITUDE_OUT_OF_RANGE"
        );
    }


    // ========================================================
    // LATITUDE VALIDATION
    // ========================================================

    if (
        latitude === undefined ||
        latitude === null
    ) {

        throw createSocketEventError(

            "Latitude is required",

            "LATITUDE_REQUIRED"
        );
    }


    if (
        typeof latitude !== "number" ||
        !Number.isFinite(latitude)
    ) {

        throw createSocketEventError(

            "Latitude must be a valid number",

            "INVALID_LATITUDE"
        );
    }


    if (
        latitude < -90 ||
        latitude > 90
    ) {

        throw createSocketEventError(

            "Latitude must be between -90 and 90",

            "LATITUDE_OUT_OF_RANGE"
        );
    }


    // ========================================================
    // OPTIONAL LOCATION ACCURACY VALIDATION
    // ========================================================

    if (accuracy !== undefined) {

        if (
            typeof accuracy !== "number" ||
            !Number.isFinite(accuracy) ||
            accuracy < 0
        ) {

            throw createSocketEventError(

                "Location accuracy must be a valid non-negative number",

                "INVALID_LOCATION_ACCURACY"
            );
        }
    }


    // Return only validated fields.

    return {

        longitude,

        latitude,

        accuracy: accuracy ?? null
    };
}


// ============================================================
// 9. CHECK LOCATION UPDATE COOLDOWN
// ============================================================

function checkLocationUpdateCooldown(socket) {

    const lastLocationUpdateAt =
        socket.data.lastLocationUpdateAt;


    if (!Number.isFinite(lastLocationUpdateAt)) {

        return;
    }


    const elapsedTime =
        Date.now() - lastLocationUpdateAt;


    if (elapsedTime < LOCATION_UPDATE_INTERVAL) {

        const retryAfterMs =
            LOCATION_UPDATE_INTERVAL - elapsedTime;


        throw createSocketEventError(

            "Location was updated recently. Please wait",

            "LOCATION_UPDATE_TOO_FREQUENT",

            429,

            {
                retryAfter: Math.ceil(
                    retryAfterMs / 1000
                )
            }
        );
    }
}


// ============================================================
// 10. HANDLE LOCATION UPDATE EVENT
// ============================================================

async function handleLocationUpdate(
    socket,
    payload,
    acknowledgement
) {

    try {

        // Validate authenticated user.

        const userId =
            validateAuthenticatedSocket(socket);


        // Check rate limit.

        checkEventRateLimit(

            socket,

            SOCKET_EVENTS.LOCATION_UPDATE
        );


        // Validate incoming location data.

        const validatedLocation =
            validateLocationPayload(payload);


        // Prevent overlapping location updates.

        if (socket.data.locationUpdateInProgress) {

            throw createSocketEventError(

                "A location update is already in progress",

                "LOCATION_UPDATE_IN_PROGRESS",

                409
            );
        }


        // Check minimum update interval.

        checkLocationUpdateCooldown(socket);


        const {
            longitude,
            latitude,
            accuracy
        } = validatedLocation;


        // Lock location update operation.

        socket.data.locationUpdateInProgress = true;

        socket.data.lastLocationUpdateAt = Date.now();


        try {

            const updatedAt = new Date();


            // Update only the authenticated user's location.

            const updatedUser = await UserModel
                .findByIdAndUpdate(

                    userId,

                    {
                        $set: {

                            location: {

                                type: "Point",

                                coordinates: [
                                    longitude,
                                    latitude
                                ]
                            },

                            updatedAt: updatedAt
                        }
                    },

                    {
                        new: true,

                        runValidators: true,

                        upsert: false
                    }
                )
                .select("_id location updatedAt")
                .lean();


            // Verify user still exists.

            if (!updatedUser) {

                throw createSocketEventError(

                    "User no longer exists",

                    "USER_NOT_FOUND",

                    401
                );
            }


            // Revalidate connection after database operation.

            validateAuthenticatedSocket(socket);


            // Return successful location update.

            sendSuccessResponse(

                socket,

                SOCKET_EVENTS.LOCATION_UPDATED,

                "Location updated successfully",

                {
                    location: updatedUser.location,

                    accuracy: accuracy,

                    updatedAt: updatedUser.updatedAt
                },

                acknowledgement
            );


        } finally {

            // Always release the location update lock.

            socket.data.locationUpdateInProgress = false;
        }


    } catch (error) {

        handleSocketEventError(

            socket,

            SOCKET_EVENTS.LOCATION_UPDATE,

            error,

            acknowledgement
        );
    }
}


// ============================================================
// 11. VALIDATE EMPTY EVENT PAYLOAD
// ============================================================

function validateEmptyPayload(payload) {

    if (
        payload === undefined ||
        payload === null
    ) {

        return;
    }


    if (
        typeof payload !== "object" ||
        Array.isArray(payload) ||
        Object.keys(payload).length > 0
    ) {

        throw createSocketEventError(

            "This event does not accept additional data",

            "INVALID_EVENT_PAYLOAD"
        );
    }
}


// ============================================================
// 12. HANDLE NOTIFICATION SYNCHRONIZATION
// ============================================================

function handleNotificationSync(
    socket,
    payload,
    acknowledgement
) {

    try {

        // Verify authenticated socket.

        validateAuthenticatedSocket(socket);


        // Check rate limit.

        checkEventRateLimit(

            socket,

            SOCKET_EVENTS.NOTIFICATION_SYNC
        );


        // This event does not require a payload.

        validateEmptyPayload(payload);


        /*
            MongoDB remains the source of truth.

            The frontend should use existing notification
            REST APIs to retrieve missed notifications
            and the latest unread count.

            We do not duplicate notification controller
            logic inside this socket handler.
        */


        sendSuccessResponse(

            socket,

            SOCKET_EVENTS.NOTIFICATION_SYNC_REQUIRED,

            "Notification synchronization requested",

            {
                refreshNotifications: true,

                refreshUnreadCount: true
            },

            acknowledgement
        );


    } catch (error) {

        handleSocketEventError(

            socket,

            SOCKET_EVENTS.NOTIFICATION_SYNC,

            error,

            acknowledgement
        );
    }
}


// ============================================================
// 13. HANDLE APPLICATION-LEVEL PING
// ============================================================

function handleSocketPing(
    socket,
    payload,
    acknowledgement
) {

    try {

        // Verify authenticated socket.

        validateAuthenticatedSocket(socket);


        // Check rate limit.

        checkEventRateLimit(

            socket,

            SOCKET_EVENTS.SOCKET_PING
        );


        // Ping does not require additional data.

        validateEmptyPayload(payload);


        sendSuccessResponse(

            socket,

            SOCKET_EVENTS.SOCKET_PONG,

            "Socket connection is active",

            {
                connected: true,

                serverTime: new Date().toISOString()
            },

            acknowledgement
        );


    } catch (error) {

        handleSocketEventError(

            socket,

            SOCKET_EVENTS.SOCKET_PING,

            error,

            acknowledgement
        );
    }
}


// ============================================================
// 14. CENTRALIZED SOCKET EVENT ERROR HANDLER
// ============================================================

function handleSocketEventError(
    socket,
    eventName,
    error,
    acknowledgement
) {

    let responseError;


    // Handle expected application errors.

    if (
        typeof error?.code === "string" &&
        Number.isInteger(error?.status) &&
        error.status >= 400 &&
        error.status < 500
    ) {

        responseError = error;

    } else {

        // Log unexpected errors without exposing sensitive data.

        console.error(

            "Socket event error:",

            eventName,

            "|",

            error?.name || "UnknownError"
        );


        responseError = createSocketEventError(

            "Unable to process socket event. Please try again later",

            "INTERNAL_SOCKET_ERROR",

            500
        );
    }


    if (!socket.connected) {

        return;
    }


    // Send error response.

    sendErrorResponse(

        socket,

        eventName,

        responseError,

        acknowledgement
    );


    // Handle expired sessions.

    if (responseError.code === "TOKEN_EXPIRED") {

        socket.emit(

            SOCKET_EVENTS.SESSION_EXPIRED,

            {
                code: "TOKEN_EXPIRED",

                message: responseError.message
            }
        );


        socket.disconnect(true);

        return;
    }


    // Disconnect invalid or deleted users.

    if (

        responseError.code === "UNAUTHORIZED_SOCKET" ||

        responseError.code === "USER_NOT_FOUND"

    ) {

        socket.emit(

            SOCKET_EVENTS.SESSION_TERMINATED,

            {
                code: responseError.code,

                message: responseError.message
            }
        );


        socket.disconnect(true);
    }
}


// ============================================================
// 15. NORMALIZE EVENT ARGUMENTS
// ============================================================

function normalizeEventArguments(args) {

    /*
        Supported client calls:

        socket.emit("event", payload, callback);

        socket.emit("event", payload);

        socket.emit("event", callback);

        socket.emit("event");
    */


    const eventArguments = [...args];


    let acknowledgement;


    const lastArgument =
        eventArguments[eventArguments.length - 1];


    if (typeof lastArgument === "function") {

        acknowledgement = eventArguments.pop();
    }


    if (eventArguments.length > 1) {

        return {

            valid: false,

            payload: undefined,

            acknowledgement
        };
    }


    return {

        valid: true,

        payload: eventArguments[0],

        acknowledgement
    };
}


// ============================================================
// 16. REGISTER INDIVIDUAL SOCKET EVENT
// ============================================================

function registerEvent(socket, eventName, handler) {

    socket.on(eventName, (...args) => {

        const {

            valid,

            payload,

            acknowledgement

        } = normalizeEventArguments(args);


        if (!valid) {

            return handleSocketEventError(

                socket,

                eventName,

                createSocketEventError(

                    "Invalid socket event arguments",

                    "INVALID_EVENT_ARGUMENTS"
                ),

                acknowledgement
            );
        }


        // Catch unexpected asynchronous handler failures.

        Promise.resolve()
            .then(() => {

                return handler(

                    socket,

                    payload,

                    acknowledgement
                );
            })
            .catch(error => {

                handleSocketEventError(

                    socket,

                    eventName,

                    error,

                    acknowledgement
                );
            });
    });
}


// ============================================================
// 17. REGISTER ALL SOCKET EVENTS
// ============================================================

function registerSocketEvents(io, socket) {

    // Validate Socket.IO server.

    if (
        !io ||
        typeof io.to !== "function"
    ) {

        throw new Error(
            "A valid Socket.IO server is required"
        );
    }


    // Validate socket.

    if (
        !socket ||
        typeof socket.on !== "function" ||
        typeof socket.emit !== "function"
    ) {

        throw new Error(
            "A valid socket connection is required"
        );
    }


    // Verify authenticated connection.

    validateAuthenticatedSocket(socket);


    // Prevent duplicate event listeners.

    if (registeredSockets.has(socket)) {

        return false;
    }


    // Initialize per-socket event state.

    socket.data.eventRateLimits = Object.create(null);

    socket.data.lastLocationUpdateAt = null;

    socket.data.locationUpdateInProgress = false;


    // ========================================================
    // REGISTER LOCATION UPDATE EVENT
    // ========================================================

    registerEvent(

        socket,

        SOCKET_EVENTS.LOCATION_UPDATE,

        handleLocationUpdate
    );


    // ========================================================
    // REGISTER NOTIFICATION SYNC EVENT
    // ========================================================

    registerEvent(

        socket,

        SOCKET_EVENTS.NOTIFICATION_SYNC,

        handleNotificationSync
    );


    // ========================================================
    // REGISTER APPLICATION PING EVENT
    // ========================================================

    registerEvent(

        socket,

        SOCKET_EVENTS.SOCKET_PING,

        handleSocketPing
    );


    // ========================================================
    // CLEAN UP EVENT STATE ON DISCONNECTION
    // ========================================================

    socket.once("disconnect", () => {

        delete socket.data.eventRateLimits;

        delete socket.data.lastLocationUpdateAt;

        delete socket.data.locationUpdateInProgress;
    });


    registeredSockets.add(socket);


    return true;
}


// ============================================================
// 18. EXPORT SOCKET EVENTS
// ============================================================

module.exports = {

    SOCKET_EVENTS,

    registerSocketEvents
};