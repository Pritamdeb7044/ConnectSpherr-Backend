const { Server } = require("socket.io");
const mongoose = require("mongoose");

const {
    socketAuthMiddleware
} = require("../Middleware/SocketAuthMiddleware");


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

function validateEventName(eventName) {

    if (
        typeof eventName !== "string" ||
        eventName.trim().length === 0 ||
        eventName !== eventName.trim() ||
        eventName.length > 100
    ) {

        throw new Error("Invalid socket event name");
    }


    // Reserved Socket.IO event names.

    const reservedEvents = new Set([
        "connect",
        "connect_error",
        "disconnect",
        "disconnecting",
        "newListener",
        "removeListener"
    ]);


    if (reservedEvents.has(eventName)) {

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
        Multiple origins can be configured using
        comma-separated environment variable values.
    */

    const configuredOrigins = (
        process.env.FRONTEND_URL || ""
    )
        .split(",")
        .map(origin => origin.trim())
        .filter(Boolean);


    const allowedOrigins = new Set();


    // Allow local frontend during development.

    if (process.env.NODE_ENV !== "production") {

        allowedOrigins.add("http://localhost:3000");

        allowedOrigins.add("http://127.0.0.1:3000");
    }


    // Validate configured frontend origins.

    for (const origin of configuredOrigins) {

        let parsedURL;

        try {

            parsedURL = new URL(origin);

        } catch (err) {

            throw new Error(
                `Invalid frontend origin: ${origin}`
            );
        }


        if (
            parsedURL.protocol !== "http:" &&
            parsedURL.protocol !== "https:"
        ) {

            throw new Error(
                "Frontend origin must use HTTP or HTTPS"
            );
        }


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


    // Prevent accidental insecure production configuration.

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

    const tokenExpiresAt = socket.data.tokenExpiresAt;


    /*
        Existing JWTs without an expiration claim are
        temporarily supported for compatibility.

        We should eventually enforce expiration in both
        HTTP and Socket.IO authentication.
    */

    if (tokenExpiresAt === null ||
        tokenExpiresAt === undefined) {

        return;
    }


    let expirationTimer = null;


    // Clear timer when socket disconnects.

    socket.once("disconnect", () => {

        if (expirationTimer !== null) {

            clearTimeout(expirationTimer);

            expirationTimer = null;
        }
    });


    function scheduleExpiration() {

        // Socket may already have disconnected.

        if (!socket.connected) {

            return;
        }


        const remainingTime =
            tokenExpiresAt - Date.now();


        // Token has expired.

        if (
            !Number.isFinite(remainingTime) ||
            remainingTime <= 0
        ) {

            socket.emit("session:expired", {

                code: "TOKEN_EXPIRED",

                message:
                    "Your session has expired. Please log in again."
            });


            socket.disconnect(true);

            return;
        }


        /*
            Node.js does not support timers larger
            than 2147483647 milliseconds.

            Schedule long sessions in smaller intervals.
        */

        expirationTimer = setTimeout(

            scheduleExpiration,

            Math.min(remainingTime, MAX_TIMEOUT)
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

    // Validate HTTP server.

    if (
        !httpServer ||
        typeof httpServer.on !== "function" ||
        typeof httpServer.listen !== "function"
    ) {

        throw new Error(
            "A valid HTTP server is required"
        );
    }


    if (shutdownPromise) {

        throw new Error(
            "Socket.IO server is shutting down"
        );
    }


    // Prevent duplicate server initialization.

    if (io) {

        if (io.httpServer !== httpServer) {

            throw new Error(
                "Socket.IO is already attached to another HTTP server"
            );
        }

        return io;
    }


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

            methods: ["GET", "POST"],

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

        // Server sends heartbeat every 25 seconds.

        pingInterval: 25000,


        // Client must respond within 20 seconds.

        pingTimeout: 20000,


        // ====================================================
        // CONNECTION TIMEOUT
        // ====================================================

        connectTimeout: 10000,


        // ====================================================
        // PAYLOAD SIZE LIMIT
        // ====================================================

        // Maximum incoming message size: 100 KB.

        maxHttpBufferSize: 100 * 1024,


        // ====================================================
        // COMPRESSION CONFIGURATION
        // ====================================================

        perMessageDeflate: false,


        // Do not serve the Socket.IO browser client script.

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
            // HANDLE SESSION EXPIRATION
            // ================================================

            handleSocketSessionExpiration(socket);


            if (!socket.connected) {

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

            socket.on("error", (err) => {

                console.error(
                    "Socket error:",
                    socket.id,
                    "|",
                    err?.name || "UnknownError"
                );
            });


            // ================================================
            // JOIN PRIVATE USER ROOM
            // ================================================

            const userRoom = getUserRoom(userId);


            /*
                Room membership is determined by the
                authenticated JWT.

                Never accept the user ID or room name
                directly from the client.
            */

            await socket.join(userRoom);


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


            // ================================================
            // SEND CONNECTION ACKNOWLEDGEMENT
            // ================================================

            socket.emit("socket:ready", {

                status: "success",

                message:
                    "Real-time notification connection established",

                connectedAt: new Date().toISOString()
            });


            // ================================================
            // REGISTER CUSTOM SOCKET EVENTS
            // ================================================

            /*
                SocketEvents.js will be integrated here
                after we implement that file.

                Example:

                registerSocketEvents(io, socket);
            */


        } catch (err) {

            console.error(
                "Socket connection initialization error:",
                err?.name || "UnknownError"
            );

            socket.disconnect(true);
        }
    });


    // ========================================================
    // 10. HANDLE ENGINE.IO CONNECTION ERRORS
    // ========================================================

    io.engine.on("connection_error", (err) => {

        console.error(
            "Socket handshake error:",
            err.code,
            err.message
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

    return io !== null && shutdownPromise === null;
}


// ============================================================
// 13. SEND EVENT TO A SINGLE USER
// ============================================================

function emitToUser(userId, eventName, payload) {

    try {

        // Validate user ID.

        if (!isValidUserId(userId)) {

            throw new Error("Invalid user ID");
        }


        // Validate event name.

        validateEventName(eventName);


        // Get Socket.IO server.

        const socketServer = getIO();


        // Generate private user room.

        const userRoom = getUserRoom(userId);


        // Emit event to all connected devices of user.

        socketServer
            .to(userRoom)
            .emit(eventName, payload);


        return true;


    } catch (err) {

        console.error(
            "emitToUser error:",
            err.message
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

function emitToUsers(userIds, eventName, payload) {

    try {

        // Validate recipient array.

        if (
            !Array.isArray(userIds) ||
            userIds.length === 0
        ) {

            return false;
        }


        validateEventName(eventName);


        const socketServer = getIO();


        // Validate and remove duplicate recipient rooms.

        const userRooms = [
            ...new Set(
                userIds.map(userId => getUserRoom(userId))
            )
        ];


        // Broadcast only to the selected private rooms.

        socketServer
            .to(userRooms)
            .emit(eventName, payload);


        return true;


    } catch (err) {

        console.error(
            "emitToUsers error:",
            err.message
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


        // Notify connected devices.

        socketServer
            .to(userRoom)
            .emit("session:terminated", {

                code: "SESSION_TERMINATED",

                message:
                    "Your real-time session has been terminated"
            });


        // Disconnect all sockets belonging to this user.

        socketServer
            .in(userRoom)
            .disconnectSockets(true);


        return true;


    } catch (err) {

        console.error(
            "disconnectUserSockets error:",
            err.message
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


    if (!io) {

        return Promise.resolve();
    }


    const socketServer = io;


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