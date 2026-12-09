const jwt = require("jsonwebtoken");
const cookie = require("cookie");
const mongoose = require("mongoose");
const UserModel = require("../Models/UserModel");


// ============================================================
// SOCKET AUTHENTICATION ERROR
// ============================================================

function createSocketAuthError(message, code, status = 401) {

    const error = new Error(message);

    error.data = {
        code: code,
        status: status
    };

    return error;
}


// ============================================================
// COOKIE PARSER COMPATIBILITY
// ============================================================

function parseAuthenticationCookies(cookieHeader) {

    // Support newer versions of the cookie package.

    if (typeof cookie.parseCookie === "function") {

        return cookie.parseCookie(cookieHeader);
    }


    // Support older versions of the cookie package.

    if (typeof cookie.parse === "function") {

        return cookie.parse(cookieHeader);
    }


    // Neither parsing function is available.

    throw createSocketAuthError(
        "Authentication service is unavailable",
        "AUTH_CONFIGURATION_ERROR",
        503
    );
}


// ============================================================
// SOCKET AUTHENTICATION MIDDLEWARE
// ============================================================

async function socketAuthMiddleware(socket, next) {

    try {

        // ====================================================
        // 1. VALIDATE SERVER CONFIGURATION
        // ====================================================

        const secretKey = process.env.SECRET_KEY;

        if (
            typeof secretKey !== "string" ||
            secretKey.trim().length === 0
        ) {

            console.error(
                "Socket authentication: SECRET_KEY is missing"
            );

            return next(
                createSocketAuthError(
                    "Authentication service is unavailable",
                    "AUTH_CONFIGURATION_ERROR",
                    503
                )
            );
        }


        // ====================================================
        // 2. EXTRACT COOKIE HEADER
        // ====================================================

        const cookieHeader = socket.handshake?.headers?.cookie;

        if (
            typeof cookieHeader !== "string" ||
            cookieHeader.trim().length === 0
        ) {

            return next(
                createSocketAuthError(
                    "Authentication cookie is missing",
                    "COOKIE_MISSING"
                )
            );
        }


        // ====================================================
        // 3. PARSE COOKIES
        // ====================================================

        let cookies;

        try {

            cookies = parseAuthenticationCookies(cookieHeader);

        } catch (err) {

            // Handle unavailable cookie parser separately.

            if (err.data?.code === "AUTH_CONFIGURATION_ERROR") {

                console.error(
                    "Socket authentication: Cookie parser is unavailable"
                );

                return next(err);
            }


            // Log error information without exposing cookie values.

            console.error(
                "Socket authentication cookie parsing error:",
                err.name
            );

            return next(
                createSocketAuthError(
                    "Invalid authentication cookie",
                    "INVALID_COOKIE"
                )
            );
        }


        // ====================================================
        // 4. EXTRACT JWT TOKEN
        // ====================================================

        const token = cookies?.jwt;

        if (
            typeof token !== "string" ||
            token.trim().length === 0
        ) {

            return next(
                createSocketAuthError(
                    "Authentication token is missing",
                    "TOKEN_MISSING"
                )
            );
        }


        // ====================================================
        // 5. VERIFY JWT TOKEN
        // ====================================================

        let decodedToken;

        try {

            decodedToken = jwt.verify(
                token,
                secretKey,
                {
                    algorithms: ["HS256"]
                }
            );

        } catch (err) {

            // Expired JWT token.

            if (err.name === "TokenExpiredError") {

                return next(
                    createSocketAuthError(
                        "Your session has expired. Please log in again",
                        "TOKEN_EXPIRED"
                    )
                );
            }


            // Token is not active yet.

            if (err.name === "NotBeforeError") {

                return next(
                    createSocketAuthError(
                        "Authentication token is not active",
                        "TOKEN_NOT_ACTIVE"
                    )
                );
            }


            // Malformed token or invalid signature.

            if (err.name === "JsonWebTokenError") {

                return next(
                    createSocketAuthError(
                        "Invalid authentication token",
                        "INVALID_TOKEN"
                    )
                );
            }

            throw err;
        }


        // ====================================================
        // 6. VALIDATE JWT PAYLOAD
        // ====================================================

        if (
            !decodedToken ||
            typeof decodedToken !== "object" ||
            Array.isArray(decodedToken)
        ) {

            return next(
                createSocketAuthError(
                    "Invalid authentication payload",
                    "INVALID_TOKEN_PAYLOAD"
                )
            );
        }


        // ====================================================
        // 7. VALIDATE AUTHENTICATED USER ID
        // ====================================================

        const userId = decodedToken.id;

        if (
            typeof userId !== "string" ||
            !mongoose.isObjectIdOrHexString(userId)
        ) {

            return next(
                createSocketAuthError(
                    "Invalid authenticated user",
                    "INVALID_USER_ID"
                )
            );
        }


        // ====================================================
        // 8. VERIFY USER EXISTS IN DATABASE
        // ====================================================

        const user = await UserModel
            .findById(userId)
            .select("_id name")
            .lean();

        if (!user) {

            return next(
                createSocketAuthError(
                    "User no longer exists",
                    "USER_NOT_FOUND"
                )
            );
        }


        // ====================================================
        // 9. CHECK TOKEN EXPIRATION AGAIN
        // ====================================================

        /*
            The token may expire while the database query
            is being executed.
        */

        if (
            decodedToken.exp !== undefined &&
            decodedToken.exp * 1000 <= Date.now()
        ) {

            return next(
                createSocketAuthError(
                    "Your session has expired. Please log in again",
                    "TOKEN_EXPIRED"
                )
            );
        }


        // ====================================================
        // 10. ATTACH AUTHENTICATED USER TO SOCKET
        // ====================================================

        /*
            Never attach the entire user document.
            Sensitive information such as passwords and OTPs
            should not be stored inside the socket object.
        */

        socket.data.user = {

            _id: user._id.toString(),

            name: user.name

        };


        // Store authenticated user ID for private rooms.

        socket.data.userId = user._id.toString();


        // Store JWT expiration for session lifecycle management.

        socket.data.tokenExpiresAt =
            typeof decodedToken.exp === "number"
                ? decodedToken.exp * 1000
                : null;


        // ====================================================
        // 11. AUTHENTICATION SUCCESSFUL
        // ====================================================

        return next();


    } catch (err) {

        // ====================================================
        // 12. HANDLE DATABASE / UNEXPECTED SERVER ERRORS
        // ====================================================

        console.error(
            "Socket authentication error:",
            err.name
        );

        return next(
            createSocketAuthError(
                "Unable to authenticate socket connection",
                "SOCKET_AUTH_ERROR",
                503
            )
        );
    }
}


// ============================================================
// EXPORT MIDDLEWARE
// ============================================================

module.exports = {
    socketAuthMiddleware
};