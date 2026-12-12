const { Server } = require("socket.io");

const mongoose = require("mongoose");

const {
    socketAuthMiddleware
} = require("../Middleware/SocketAuthMiddleware");

const {
    SOCKET_EVENTS,
    registerSocketEvents
} = require("./SocketEvents");


// ============================================================
// 1. SOCKET SERVER INSTANCE
// ============================================================

let io = null;

let shutdownPromise = null;


// Maximum safe timeout supported by Node.js.

const MAX_TIMEOUT = 2147483647;


// ============================================================
// 2. VALIDATE USER ID
// ============================================================

function isValidUserId(userId) {

    return mongoose.isObjectIdOrHexString(userId);
}


// ============================================================
// 3. GENERATE PRIVATE USER ROOM
// ============================================================

function getUserRoom(userId) {

    if (!isValidUserId(userId)) {

        throw new Error("Invalid user ID");
    }


    const normalizedUserId =
        new mongoose.Types.ObjectId(userId).toString();


    return `user:${normalizedUserId}`;
}


// ============================================================
// 4. VALIDATE EVENT NAME
// ============================================================

const RESERVED_EVENTS = new Set([

    "connect",

    "connect_error",

    "disconnect",

    "disconnecting",

    "newListener",

    "removeListener"
]);


function validateEventName(eventName) {

    if (

        typeof eventName !== "string" ||

        eventName.trim().length === 0 ||

        eventName !== eventName.trim() ||

        eventName.length > 100

    ) {

        throw new Error("Invalid socket event name");
    }


    // Prevent emission of reserved Socket.IO events.

    if (RESERVED_EVENTS.has(eventName)) {

        throw new Error(

            "Reserved Socket.IO event name cannot be emitted"
        );
    }
}


// ============================================================
// 5. CONFIGURE ALLOWED FRONTEND ORIGINS
// ============================================================

function getAllowedOrigins() {

    /*
        Multiple frontend origins can be configured
        using comma-separated environment variables.
    */

    const configuredOrigins = (

        process.env.FRONTEND_URL || ""

    )
        .split(",")
        .map(origin => origin.trim())
        .filter(Boolean);


    const allowedOrigins = new Set();


    // ========================================================
    // DEVELOPMENT FRONTEND ORIGINS
    // ========================================================

    if (process.env.NODE_ENV !== "production") {

        allowedOrigins.add(
            "http://localhost:3000"
        );

        allowedOrigins.add(
            "http://127.0.0.1:3000"
        );
    }


    // ========================================================
    // VALIDATE CONFIGURED FRONTEND ORIGINS
    // ========================================================

    for (const origin of configuredOrigins) {

        let parsedURL;


        try {

            parsedURL = new URL(origin);

        } catch (error) {

            throw new Error(
                `Invalid frontend origin: ${origin}`
            );
        }


        // Only HTTP and HTTPS are supported.

        if (

            parsedURL.protocol !== "http:" &&

            parsedURL.protocol !== "https:"

        ) {

            throw new Error(

                "Frontend origin must use HTTP or HTTPS"
            );
        }


        // Reject credentials, paths and query parameters.

        if (

            parsedURL.username ||

            parsedURL.password ||

            parsedURL.pathname !== "/" ||

            parsedURL.search ||

            parsedURL.hash

        ) {

            throw new Error(

                "Frontend origin must not contain credentials, paths or query parameters"
            );
        }


        // Production frontend must use HTTPS.

        if (

            process.env.NODE_ENV === "production" &&

            parsedURL.protocol !== "https:"

        ) {

            throw new Error(

                "Production frontend origin must use HTTPS"
            );
        }


        allowedOrigins.add(parsedURL.origin);
    }


    // ========================================================
    // PREVENT INVALID PRODUCTION CONFIGURATION
    // ========================================================

    if (allowedOrigins.size === 0) {

        throw new Error(

            "No allowed frontend origins configured"
        );
    }


    return allowedOrigins;
}


// ============================================================
// 6. HANDLE SOCKET SESSION EXPIRATION
// ============================================================

function handleSocketSessionExpiration(socket) {

    const tokenExpiresAt =
        socket.data.tokenExpiresAt;


    /*
        Existing JWTs without an expiration claim
        are temporarily supported for compatibility.
    */

    if (

        tokenExpiresAt === null ||

        tokenExpiresAt === undefined

    ) {

        return;
    }


    let expirationTimer = null;


    // ========================================================
    // CLEAN UP EXPIRATION TIMER ON DISCONNECTION
    // ========================================================

    socket.once("disconnect", () => {

        if (expirationTimer !== null) {

            clearTimeout(expirationTimer);

            expirationTimer = null;
        }
    });


    // ========================================================
    // SCHEDULE SESSION EXPIRATION
    // ========================================================

    function scheduleExpiration() {

        if (!socket.connected) {

            return;
        }


        const remainingTime =
            tokenExpiresAt - Date.now();


        // ====================================================
        // HANDLE EXPIRED TOKEN
        // ====================================================

        if (

            !Number.isFinite(remainingTime) ||

            remainingTime <= 0

        ) {

            socket.emit(

                SOCKET_EVENTS.SESSION_EXPIRED,

                {

                    code: "TOKEN_EXPIRED",

                    message:
                        "Your session has expired. Please log in again."
                }
            );


            socket.disconnect(true);

            return;
        }


        // ====================================================
        // SCHEDULE EXPIRATION TIMER
        // ====================================================

        /*
            Node.js does not support timers greater
            than 2147483647 milliseconds.

            Longer sessions are scheduled in
            smaller intervals.
        */

        expirationTimer = setTimeout(

            scheduleExpiration,

            Math.min(
                remainingTime,
                MAX_TIMEOUT
            )
        );


        // Timer should not prevent server shutdown.

        expirationTimer.unref?.();
    }


    scheduleExpiration();
}


// ============================================================
// 7. INITIALIZE SOCKET.IO SERVER
// ============================================================

function initializeSocketServer(httpServer) {

    // ========================================================
    // VALIDATE HTTP SERVER
    // ========================================================

    if (

        !httpServer ||

        typeof httpServer.on !== "function" ||

        typeof httpServer.listen !== "function"

    ) {

        throw new Error(

            "A valid HTTP server is required"
        );
    }


    // Prevent initialization during shutdown.

    if (shutdownPromise) {

        throw new Error(

            "Socket.IO server is shutting down"
        );
    }


    // ========================================================
    // PREVENT DUPLICATE INITIALIZATION
    // ========================================================

    if (io) {

        if (io.httpServer !== httpServer) {

            throw new Error(

                "Socket.IO is already attached to another HTTP server"
            );
        }


        return io;
    }


    // ========================================================
    // GET ALLOWED FRONTEND ORIGINS
    // ========================================================

    const allowedOrigins = getAllowedOrigins();


    // ========================================================
    // CREATE SOCKET.IO SERVER
    // ========================================================

    io = new Server(httpServer, {

        // Socket.IO endpoint.

        path: "/socket.io",


        // ====================================================
        // CORS CONFIGURATION
        // ====================================================

        cors: {

            origin: (origin, callback) => {

                if (

                    typeof origin === "string" &&

                    allowedOrigins.has(origin)

                ) {

                    return callback(null, true);
                }


                return callback(

                    new Error("Origin not allowed")
                );
            },

            methods: [

                "GET",

                "POST"
            ],

            credentials: true
        },


        // ====================================================
        // CONNECTION ORIGIN VALIDATION
        // ====================================================

        /*
            CORS alone does not protect native
            WebSocket connections.

            allowRequest validates the origin during
            the initial Engine.IO handshake.
        */

        allowRequest: (req, callback) => {

            const origin = req.headers.origin;


            const isAllowed =

                typeof origin === "string" &&

                allowedOrigins.has(origin);


            return callback(null, isAllowed);
        },


        // ====================================================
        // TRANSPORT CONFIGURATION
        // ====================================================

        transports: [

            "websocket",

            "polling"
        ],


        // ====================================================
        // HEARTBEAT CONFIGURATION
        // ====================================================

        pingInterval: 25000,

        pingTimeout: 20000,


        // ====================================================
        // CONNECTION TIMEOUT
        // ====================================================

        connectTimeout: 10000,


        // ====================================================
        // MAXIMUM INCOMING PAYLOAD SIZE
        // ====================================================

        maxHttpBufferSize: 100 * 1024,


        // ====================================================
        // COMPRESSION CONFIGURATION
        // ====================================================

        perMessageDeflate: false,


        // Do not serve Socket.IO browser client script.

        serveClient: false
    });


    // ========================================================
    // 8. REGISTER SOCKET AUTHENTICATION MIDDLEWARE
    // ========================================================

    io.use(socketAuthMiddleware);


    // ========================================================
    // 9. HANDLE SUCCESSFUL SOCKET CONNECTION
    // ========================================================

    io.on("connection", async (socket) => {

        try {

            // ================================================
            // VALIDATE AUTHENTICATED USER
            // ================================================

            const userId = socket.data?.userId;


            if (!isValidUserId(userId)) {

                console.error(

                    "Socket connection rejected: Invalid authenticated user"
                );


                socket.disconnect(true);

                return;
            }


            // ================================================
            // HANDLE SOCKET DISCONNECTION
            // ================================================

            socket.on("disconnect", (reason) => {

                console.log(

                    "Socket disconnected:",

                    socket.id,

                    "| Reason:",

                    reason
                );
            });


            // ================================================
            // HANDLE SOCKET ERRORS
            // ================================================

            socket.on("error", (error) => {

                console.error(

                    "Socket error:",

                    socket.id,

                    "|",

                    error?.name || "UnknownError"
                );
            });


            // ================================================
            // HANDLE JWT SESSION EXPIRATION
            // ================================================

            handleSocketSessionExpiration(socket);


            if (!socket.connected) {

                return;
            }


            // ================================================
            // JOIN PRIVATE USER ROOM
            // ================================================

            const userRoom = getUserRoom(userId);


            /*
                Room membership is determined by
                the authenticated JWT.

                Never accept the room name or user ID
                directly from the client.
            */

            await socket.join(userRoom);


            if (!socket.connected) {

                return;
            }


            // ================================================
            // REGISTER CUSTOM SOCKET EVENTS
            // ================================================

            /*
                IMPORTANT:

                Register all incoming socket events
                before emitting socket:ready.

                The frontend LocationContext starts
                location synchronization when it
                receives socket:ready.
            */

            registerSocketEvents(io, socket);


            if (!socket.connected) {

                return;
            }


            // ================================================
            // CONNECTION SUCCESS LOG
            // ================================================

            console.log(

                "Socket connected:",

                socket.id
            );


            console.log(

                "Custom socket events registered:",

                socket.id
            );


            // ================================================
            // SEND CONNECTION READY EVENT
            // ================================================

            socket.emit(

                SOCKET_EVENTS.SOCKET_READY,

                {

                    status: "success",

                    message:
                        "Real-time notification connection established",

                    connectedAt:
                        new Date().toISOString()
                }
            );


        } catch (error) {

            console.error(

                "Socket connection initialization error:",

                error?.name || "UnknownError"
            );


            if (socket.connected) {

                socket.emit(

                    SOCKET_EVENTS.SOCKET_ERROR,

                    {

                        status: "failure",

                        code: "SOCKET_INITIALIZATION_FAILED",

                        statusCode: 500,

                        message:
                            "Unable to initialize real-time connection",

                        timestamp:
                            new Date().toISOString()
                    }
                );


                socket.disconnect(true);
            }
        }
    });


    // ========================================================
    // 10. HANDLE ENGINE.IO CONNECTION ERRORS
    // ========================================================

    io.engine.on("connection_error", (error) => {

        console.error(

            "Socket handshake error:",

            error.code,

            error.message
        );
    });


    console.log(

        "Socket.IO server initialized successfully"
    );


    return io;
}


// ============================================================
// 11. GET SOCKET.IO SERVER INSTANCE
// ============================================================

function getIO() {

    if (!io || shutdownPromise) {

        throw new Error(

            "Socket.IO server is not available"
        );
    }


    return io;
}


// ============================================================
// 12. CHECK SOCKET SERVER INITIALIZATION
// ============================================================

function isSocketServerInitialized() {

    return (

        io !== null &&

        shutdownPromise === null
    );
}


// ============================================================
// 13. SEND EVENT TO A SINGLE USER
// ============================================================

function emitToUser(
    userId,
    eventName,
    payload
) {

    try {

        // Validate user ID.

        if (!isValidUserId(userId)) {

            throw new Error("Invalid user ID");
        }


        // Validate event name.

        validateEventName(eventName);


        // Get Socket.IO server instance.

        const socketServer = getIO();


        // Generate private user room.

        const userRoom = getUserRoom(userId);


        // Emit event to all connected devices
        // belonging to the specified user.

        socketServer

            .to(userRoom)

            .emit(eventName, payload);


        return true;


    } catch (error) {

        console.error(

            "emitToUser error:",

            error.message
        );


        /*
            Socket delivery failure must not cause
            an already committed database operation
            to be reported as failed.
        */

        return false;
    }
}


// ============================================================
// 14. SEND EVENT TO MULTIPLE USERS
// ============================================================

function emitToUsers(
    userIds,
    eventName,
    payload
) {

    try {

        // Validate recipient array.

        if (

            !Array.isArray(userIds) ||

            userIds.length === 0

        ) {

            return false;
        }


        // Validate event name.

        validateEventName(eventName);


        // Get Socket.IO server instance.

        const socketServer = getIO();


        // ====================================================
        // GENERATE UNIQUE PRIVATE USER ROOMS
        // ====================================================

        const userRooms = [

            ...new Set(

                userIds.map(

                    userId => getUserRoom(userId)
                )
            )
        ];


        // ====================================================
        // EMIT ONLY TO SELECTED USERS
        // ====================================================

        socketServer

            .to(userRooms)

            .emit(eventName, payload);


        return true;


    } catch (error) {

        console.error(

            "emitToUsers error:",

            error.message
        );


        return false;
    }
}


// ============================================================
// 15. CHECK WHETHER USER IS ONLINE
// ============================================================

async function isUserOnline(userId) {

    const socketServer = getIO();


    const userRoom = getUserRoom(userId);


    const connectedSockets = await socketServer

        .in(userRoom)

        .allSockets();


    return connectedSockets.size > 0;
}


// ============================================================
// 16. GET USER'S ACTIVE CONNECTION COUNT
// ============================================================

async function getUserConnectionCount(userId) {

    const socketServer = getIO();


    const userRoom = getUserRoom(userId);


    const connectedSockets = await socketServer

        .in(userRoom)

        .allSockets();


    return connectedSockets.size;
}


// ============================================================
// 17. DISCONNECT ALL SOCKETS BELONGING TO A USER
// ============================================================

function disconnectUserSockets(userId) {

    try {

        const socketServer = getIO();


        const userRoom = getUserRoom(userId);


        // ====================================================
        // NOTIFY ALL CONNECTED DEVICES
        // ====================================================

        socketServer

            .to(userRoom)

            .emit(

                SOCKET_EVENTS.SESSION_TERMINATED,

                {

                    code: "SESSION_TERMINATED",

                    message:
                        "Your real-time session has been terminated"
                }
            );


        // ====================================================
        // DISCONNECT ALL USER SOCKETS
        // ====================================================

        socketServer

            .in(userRoom)

            .disconnectSockets(true);


        return true;


    } catch (error) {

        console.error(

            "disconnectUserSockets error:",

            error.message
        );


        return false;
    }
}


// ============================================================
// 18. GRACEFULLY CLOSE SOCKET.IO SERVER
// ============================================================

function closeSocketServer() {

    // Reuse an existing shutdown operation.

    if (shutdownPromise) {

        return shutdownPromise;
    }


    // Socket server is not initialized.

    if (!io) {

        return Promise.resolve();
    }


    const socketServer = io;


    // ========================================================
    // CLOSE SOCKET.IO SERVER
    // ========================================================

    shutdownPromise = Promise.resolve()

        .then(() => socketServer.close())

        .then(() => {

            console.log(

                "Socket.IO server closed successfully"
            );
        })

        .finally(() => {

            io = null;

            shutdownPromise = null;
        });


    return shutdownPromise;
}


// ============================================================
// 19. EXPORT SOCKET SERVER FUNCTIONS
// ============================================================

module.exports = {

    initializeSocketServer,

    getIO,

    isSocketServerInitialized,

    getUserRoom,

    emitToUser,

    emitToUsers,

    isUserOnline,

    getUserConnectionCount,

    disconnectUserSockets,

    closeSocketServer
};