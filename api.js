// ============================================================
// 1. LOAD ENVIRONMENT VARIABLES
// ============================================================

const dotenv = require("dotenv");

dotenv.config();


// ============================================================
// 2. IMPORT DEPENDENCIES
// ============================================================

const mongoose = require("mongoose");
const express = require("express");
const http = require("http");
const dns = require("dns");
const cookieParser = require("cookie-parser");
const cors = require("cors");


// ============================================================
// 3. DNS CONFIGURATION
// ============================================================

dns.setServers([
    "1.1.1.1",
    "8.8.8.8"
]);


// ============================================================
// 4. IMPORT SOCKET SERVER
// ============================================================

const {
    initializeSocketServer,
    closeSocketServer,
    isSocketServerInitialized
} = require("./Socket/SocketServer");


// ============================================================
// 5. INITIALIZE EXPRESS AND HTTP SERVER
// ============================================================

const app = express();

const httpServer = http.createServer(app);


// ============================================================
// 6. SERVER CONFIGURATION
// ============================================================

const NODE_ENV = process.env.NODE_ENV || "development";

const IS_PRODUCTION = NODE_ENV === "production";

const IS_TEST = NODE_ENV === "test";

const PORT = IS_TEST
    ? 5000
    : Number(process.env.PORT || 5000);

const HOST = "0.0.0.0";

let isShuttingDown = false;


// ============================================================
// 7. EXPRESS CONFIGURATION
// ============================================================

// Hide Express framework information.

app.disable("x-powered-by");


// Trust Render's reverse proxy in production.

if (IS_PRODUCTION) {

    app.set("trust proxy", 1);
}


// ============================================================
// 8. CORS CONFIGURATION
// ============================================================

function getAllowedOrigins() {

    const allowedOrigins = new Set();

    // Local development origins.

    if (!IS_PRODUCTION) {

        allowedOrigins.add("http://localhost:3000");

        allowedOrigins.add("http://127.0.0.1:3000");
    }


    // Support one or multiple frontend origins.

    const configuredOrigins = (
        process.env.FRONTEND_URL || ""
    )
        .split(",")
        .map(origin => origin.trim())
        .filter(Boolean);


    for (const origin of configuredOrigins) {

        let parsedURL;

        try {

            parsedURL = new URL(origin);

        } catch (error) {

            throw new Error(
                `Invalid FRONTEND_URL: ${origin}`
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


        // An origin must not contain credentials,
        // paths, query parameters or fragments.

        if (
            parsedURL.username ||
            parsedURL.password ||
            parsedURL.pathname !== "/" ||
            parsedURL.search ||
            parsedURL.hash
        ) {

            throw new Error(
                "FRONTEND_URL must contain only a valid origin"
            );
        }


        // Production frontend must use HTTPS.

        if (
            IS_PRODUCTION &&
            parsedURL.protocol !== "https:"
        ) {

            throw new Error(
                "Production frontend origin must use HTTPS"
            );
        }


        allowedOrigins.add(parsedURL.origin);
    }


    // Prevent startup with missing production CORS settings.

    if (allowedOrigins.size === 0) {

        throw new Error(
            "No allowed frontend origins configured"
        );
    }


    return allowedOrigins;
}


const allowedOrigins = getAllowedOrigins();


const corsOptions = {

    origin: function (origin, callback) {

        // Allow non-browser requests such as Postman,
        // curl and server-to-server requests.

        if (!origin) {

            return callback(null, true);
        }


        // Validate browser origin.

        if (allowedOrigins.has(origin)) {

            return callback(null, true);
        }


        const error = new Error(
            "Origin is not allowed by CORS"
        );

        error.code = "CORS_NOT_ALLOWED";

        return callback(error);
    },


    credentials: true,


    methods: [
        "GET",
        "POST",
        "PUT",
        "DELETE",
        "PATCH",
        "OPTIONS"
    ],


    allowedHeaders: [
        "Content-Type",
        "Authorization",
        "X-Requested-With"
    ],


    optionsSuccessStatus: 204
};


app.use(cors(corsOptions));


// ============================================================
// 9. GLOBAL MIDDLEWARE
// ============================================================

app.use(express.json({

    limit: "1mb"
}));

app.use(cookieParser());


// Reject new application requests during shutdown.

app.use((req, res, next) => {

    if (isShuttingDown) {

        return res.status(503).json({

            success: false,

            message: "Server is temporarily unavailable"
        });
    }

    next();
});


// ============================================================
// 10. HEALTH CHECK ROUTE
// ============================================================

app.get("/", (req, res) => {

    return res.status(200).json({

        success: true,

        message: "ConnectSpherr Backend is running"
    });
});


// ============================================================
// 11. DETAILED HEALTH CHECK
// ============================================================

app.get("/health", (req, res) => {

    const isDatabaseConnected =
        mongoose.connection.readyState === 1;

    const isSocketInitialized =
        isSocketServerInitialized();


    const isHealthy = (

        isDatabaseConnected &&

        isSocketInitialized &&

        !isShuttingDown
    );


    return res.status(
        isHealthy ? 200 : 503
    ).json({

        success: isHealthy,

        message: isHealthy
            ? "All services are operational"
            : "One or more services are unavailable",

        services: {

            server: isShuttingDown
                ? "shutting_down"
                : "running",

            database: isDatabaseConnected
                ? "connected"
                : "disconnected",

            websocket: isSocketInitialized
                ? "initialized"
                : "not_initialized"
        },

        timestamp: new Date().toISOString()
    });
});


// ============================================================
// 12. IMPORT API ROUTERS
// ============================================================

const authRouter = require("./Routes/AuthRouter");

const activityRouter = require("./Routes/ActivityRouter");

const participationRouter = require(
    "./Routes/ParticipationRouter"
);

const rewardRouter = require("./Routes/RewardRouter");

const notificationRouter = require(
    "./Routes/NotificationRouter"
);

const dashboardRouter = require("./Routes/DashboardRouter");


// ============================================================
// 13. REGISTER API ROUTES
// ============================================================

app.use("/api/auth", authRouter);

app.use("/api/activity", activityRouter);

app.use("/api/participation", participationRouter);

app.use("/api/reward", rewardRouter);

app.use("/api/notification", notificationRouter);

app.use("/api/dashboard", dashboardRouter);


// ============================================================
// 14. HANDLE UNKNOWN ROUTES
// ============================================================

app.use((req, res) => {

    return res.status(404).json({

        success: false,

        message: "Requested endpoint was not found"
    });
});


// ============================================================
// 15. GLOBAL ERROR HANDLING MIDDLEWARE
// ============================================================

app.use((error, req, res, next) => {

    if (res.headersSent) {

        return next(error);
    }


    // CORS error.

    if (error.code === "CORS_NOT_ALLOWED") {

        return res.status(403).json({

            success: false,

            message: "Origin is not allowed"
        });
    }


    // Invalid JSON request body.

    if (error.type === "entity.parse.failed") {

        return res.status(400).json({

            success: false,

            message: "Invalid JSON request body"
        });
    }


    // Request body exceeds the configured limit.

    if (error.type === "entity.too.large") {

        return res.status(413).json({

            success: false,

            message: "Request body is too large"
        });
    }


    // Unexpected server errors.

    console.error(

        "Unhandled request error:",

        error.name,

        error.message
    );


    return res.status(500).json({

        success: false,

        message: "Internal server error"
    });
});


// ============================================================
// 16. VALIDATE SERVER CONFIGURATION
// ============================================================

function validateServerConfiguration() {

    if (
        !Number.isInteger(PORT) ||
        PORT < 1 ||
        PORT > 65535
    ) {

        throw new Error(
            "Invalid server port"
        );
    }


    if (
        !IS_TEST &&
        (
            typeof process.env.dbLink !== "string" ||
            process.env.dbLink.trim() === ""
        )
    ) {

        throw new Error(
            "MongoDB connection string is missing"
        );
    }


    if (
        typeof process.env.SECRET_KEY !== "string" ||
        process.env.SECRET_KEY.trim() === ""
    ) {

        throw new Error(
            "JWT SECRET_KEY is missing"
        );
    }
}


// ============================================================
// 17. CONNECT TO MONGODB
// ============================================================

async function connectDatabase() {

    // Tests can establish their own database connection.

    if (IS_TEST) {

        return;
    }


    // Avoid creating an unnecessary second connection.

    if (mongoose.connection.readyState === 1) {

        return;
    }


    await mongoose.connect(

        process.env.dbLink,

        {

            serverSelectionTimeoutMS: 15000
        }
    );


    console.log("Connected to DB");
}


// ============================================================
// 18. DATABASE CONNECTION EVENTS
// ============================================================

mongoose.connection.on("disconnected", () => {

    console.warn("MongoDB disconnected");
});


mongoose.connection.on("reconnected", () => {

    console.log("MongoDB reconnected");
});


mongoose.connection.on("error", error => {

    console.error(

        "MongoDB connection error:",

        error.name
    );
});


// ============================================================
// 19. START HTTP SERVER
// ============================================================

function listenToServer() {

    return new Promise((resolve, reject) => {

        function handleStartupError(error) {

            httpServer.removeListener(
                "listening",
                handleListening
            );

            reject(error);
        }


        function handleListening() {

            httpServer.removeListener(
                "error",
                handleStartupError
            );

            resolve();
        }


        httpServer.once(
            "error",
            handleStartupError
        );


        httpServer.once(
            "listening",
            handleListening
        );


        httpServer.listen(

            PORT,

            HOST
        );
    });
}


// ============================================================
// 20. SERVER INITIALIZATION
// ============================================================

async function startServer() {

    if (httpServer.listening) {

        return httpServer;
    }


    if (isShuttingDown) {

        throw new Error(
            "Server is shutting down"
        );
    }


    // Step 1: Validate environment configuration.

    validateServerConfiguration();


    // Step 2: Connect to MongoDB.

    await connectDatabase();


    // Step 3: Initialize Socket.IO using the HTTP server.

    initializeSocketServer(httpServer);


    // Step 4: Start the shared HTTP server.

    await listenToServer();


    // Step 5: Log startup information.

    console.log(
        "=========================================="
    );

    console.log(
        "ConnectSpherr Backend Started Successfully"
    );

    console.log(
        `Environment: ${NODE_ENV}`
    );

    console.log(
        `Port: ${PORT}`
    );

    console.log(
        `Host: ${HOST}`
    );

    console.log(
        "REST API: Enabled"
    );

    console.log(
        "Socket.IO: Enabled"
    );

    console.log(
        "Socket path: /socket.io"
    );

    console.log(
        "=========================================="
    );


    return httpServer;
}


// ============================================================
// 21. CLOSE HTTP SERVER
// ============================================================

function closeHttpServer() {

    return new Promise((resolve, reject) => {

        // Socket.IO may already have closed the HTTP server.

        if (!httpServer.listening) {

            return resolve();
        }


        httpServer.close(error => {

            if (
                error &&
                error.code !== "ERR_SERVER_NOT_RUNNING"
            ) {

                return reject(error);
            }

            return resolve();
        });


        // Close idle HTTP connections when supported.

        httpServer.closeIdleConnections?.();
    });
}


// ============================================================
// 22. GRACEFUL SHUTDOWN
// ============================================================

let shutdownPromise = null;

function gracefulShutdown(signal = "MANUAL") {

    // Prevent duplicate shutdown operations.

    if (shutdownPromise) {

        return shutdownPromise;
    }


    isShuttingDown = true;


    console.log(
        `Shutdown requested: ${signal}`
    );


    shutdownPromise = (async () => {

        const shutdownErrors = [];


        // Step 1: Close Socket.IO connections.

        try {

            await closeSocketServer();

            console.log(
                "Socket.IO connections closed"
            );

        } catch (error) {

            shutdownErrors.push(error);

            console.error(
                "Socket.IO shutdown error:",
                error.message
            );
        }


        // Step 2: Close the HTTP server if still running.

        try {

            await closeHttpServer();

            console.log(
                "HTTP server closed"
            );

        } catch (error) {

            shutdownErrors.push(error);

            console.error(
                "HTTP server shutdown error:",
                error.message
            );
        }


        // Step 3: Disconnect MongoDB.

        try {

            await mongoose.disconnect();

            console.log(
                "MongoDB connection closed"
            );

        } catch (error) {

            shutdownErrors.push(error);

            console.error(
                "MongoDB shutdown error:",
                error.message
            );
        }


        if (shutdownErrors.length > 0) {

            throw new AggregateError(
                shutdownErrors,
                "One or more shutdown operations failed"
            );
        }


        console.log(
            "Graceful shutdown completed successfully"
        );

    })();


    return shutdownPromise;
}


// ============================================================
// 23. PROCESS SHUTDOWN HANDLER
// ============================================================

async function handleProcessShutdown(
    signal,
    exitCode = 0
) {

    // Prevent the process from hanging indefinitely.

    const forceShutdownTimer = setTimeout(() => {

        console.error(
            "Graceful shutdown timed out. Forcing exit."
        );

        process.exit(1);

    }, 25000);


    forceShutdownTimer.unref();


    try {

        await gracefulShutdown(signal);

        clearTimeout(forceShutdownTimer);

        process.exit(exitCode);

    } catch (error) {

        clearTimeout(forceShutdownTimer);

        console.error(
            "Graceful shutdown failed:",
            error.message
        );

        process.exit(1);
    }
}


// ============================================================
// 24. START APPLICATION
// ============================================================

/*
    Start automatically only when:

    1. api.js is executed directly.
    2. Environment is not test.

    Importing api.js from a test file will not
    automatically start the HTTP server.
*/

if (require.main === module && !IS_TEST) {

    // Render deployment termination signal.

    process.once("SIGTERM", () => {

        void handleProcessShutdown("SIGTERM");
    });


    // Local terminal Ctrl + C.

    process.once("SIGINT", () => {

        void handleProcessShutdown("SIGINT");
    });


    // Start application.

    startServer().catch(error => {

        console.error(

            "Server startup failed:",

            error.name,

            error.message
        );


        void handleProcessShutdown(
            "STARTUP_FAILURE",
            1
        );
    });
}


// ============================================================
// 25. EXPORT APPLICATION COMPONENTS
// ============================================================

module.exports = {

    app,

    httpServer,

    startServer,

    gracefulShutdown
};