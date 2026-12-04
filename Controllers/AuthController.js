const UserModel = require("../Models/UserModel");

const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const util = require("util");
const bcrypt = require("bcrypt");
const crypto = require("crypto");

const {
    mailSender
} = require("../Services/ResetPasswordMailService");

const promisifiedJWTsign = util.promisify(jwt.sign);


// ============================================================
// 1. CONFIGURATION
// ============================================================

const JWT_COOKIE_NAME = "jwt";

const JWT_EXPIRATION = "7d";

const JWT_COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

const OTP_EXPIRATION = 10 * 60 * 1000;

const BCRYPT_SALT_ROUNDS = 10;

const MIN_PASSWORD_LENGTH = 8;

const MAX_PASSWORD_BYTES = 72;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const OTP_REGEX = /^\d{6}$/;


// ============================================================
// 2. COOKIE CONFIGURATION
// ============================================================

const COOKIE_OPTIONS = Object.freeze({

    httpOnly: true,

    secure: true,

    sameSite: "none",

    path: "/"
});


// ============================================================
// 3. HELPER: VALIDATE REQUEST BODY
// ============================================================

function isValidRequestBody(body) {

    return (

        body !== null &&

        typeof body === "object" &&

        !Array.isArray(body)
    );
}


// ============================================================
// 4. HELPER: NORMALIZE EMAIL
// ============================================================

function normalizeEmail(email) {

    if (typeof email !== "string") {

        return null;
    }

    return email.trim().toLowerCase();
}


// ============================================================
// 5. HELPER: VALIDATE EMAIL
// ============================================================

function isValidEmail(email) {

    return (

        typeof email === "string" &&

        email.length <= 254 &&

        EMAIL_REGEX.test(email)
    );
}


// ============================================================
// 6. HELPER: VALIDATE PASSWORD
// ============================================================

function validatePassword(password) {

    if (typeof password !== "string") {

        return {

            valid: false,

            message: "Password must be a string"
        };
    }

    if (password.length < MIN_PASSWORD_LENGTH) {

        return {

            valid: false,

            message: "Password must be at least 8 characters long"
        };
    }

    if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {

        return {

            valid: false,

            message: "Password cannot exceed 72 bytes"
        };
    }

    if (/\s/.test(password)) {

        return {

            valid: false,

            message: "Password cannot contain spaces"
        };
    }

    return {

        valid: true
    };
}


// ============================================================
// 7. HELPER: PREPARE SAFE USER RESPONSE
// ============================================================

function prepareUserResponse(user) {

    return {

        _id: user._id,

        name: user.name,

        email: user.email,

        points: user.points ?? 0,

        location: user.location,

        createdAt: user.createdAt,

        updatedAt: user.updatedAt
    };
}


// ============================================================
// 8. HELPER: GENERATE SECURE OTP
// ============================================================

function otpGenerator() {

    return crypto.randomInt(

        100000,

        1000000

    ).toString();
}


// ============================================================
// 9. HELPER: CLEAR AUTHENTICATION COOKIE
// ============================================================

function clearAuthenticationCookie(res) {

    res.clearCookie(

        JWT_COOKIE_NAME,

        COOKIE_OPTIONS
    );
}


// ============================================================
// 10. GET ME HANDLER
// ============================================================

async function getMeHandler(req, res) {

    try {

        // Validate authenticated user.

        const userId = req.user?._id;

        if (
            !userId ||
            !mongoose.isObjectIdOrHexString(userId)
        ) {

            return res.status(401).json({

                success: false,

                message: "Unauthorized access"
            });
        }


        // Fetch safe user details.

        const user = await UserModel
            .findById(userId)
            .select("name email points location createdAt")
            .lean();


        if (!user) {

            return res.status(404).json({

                success: false,

                message: "User not found."
            });
        }


        return res.status(200).json({

            success: true,

            message: "User details fetched successfully.",

            user: {

                id: user._id,

                name: user.name,

                email: user.email,

                points: user.points ?? 0,

                location: user.location,

                createdAt: user.createdAt
            }
        });

    } catch (error) {

        console.error("getMeHandler error:", error.name);

        return res.status(500).json({

            success: false,

            message: "Failed to fetch user details."
        });
    }
}


// ============================================================
// 11. SIGNUP HANDLER
// ============================================================

async function signupHandler(req, res) {

    try {

        // Validate request body.

        if (!isValidRequestBody(req.body)) {

            return res.status(400).json({

                message: "Invalid request body",

                status: "failure"
            });
        }


        const {

            name,

            email,

            password,

            confirmPassword

        } = req.body;


        // Validate required fields.

        if (
            name === undefined ||
            email === undefined ||
            password === undefined ||
            confirmPassword === undefined
        ) {

            return res.status(400).json({

                message: "Required data is missing",

                status: "failure"
            });
        }

        // =====================================================
// VALIDATE USER LOCATION
// =====================================================

const location = req.body.location;

if (
    !location ||
    typeof location !== "object" ||
    Array.isArray(location)
) {
    return res.status(400).json({
        message: "Valid community location is required",
        status: "failure"
    });
}

if (location.type !== "Point") {
    return res.status(400).json({
        message: 'Location type must be "Point"',
        status: "failure"
    });
}

if (
    !Array.isArray(location.coordinates) ||
    location.coordinates.length !== 2
) {
    return res.status(400).json({
        message: "Location must contain longitude and latitude",
        status: "failure"
    });
}

const [longitude, latitude] = location.coordinates;

if (
    typeof longitude !== "number" ||
    typeof latitude !== "number" ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude)
) {
    return res.status(400).json({
        message: "Longitude and latitude must be valid numbers",
        status: "failure"
    });
}

if (longitude < -180 || longitude > 180) {
    return res.status(400).json({
        message: "Longitude must be between -180 and 180",
        status: "failure"
    });
}

if (latitude < -90 || latitude > 90) {
    return res.status(400).json({
        message: "Latitude must be between -90 and 90",
        status: "failure"
    });
}


        // Validate name.

        if (
            typeof name !== "string" ||
            name.trim() === ""
        ) {

            return res.status(400).json({

                message: "Please provide a valid name",

                status: "failure"
            });
        }


        const normalizedName = name.trim();


        // Validate email.

        const normalizedEmail = normalizeEmail(email);

        if (!isValidEmail(normalizedEmail)) {

            return res.status(400).json({

                message: "Please provide a valid email address",

                status: "failure"
            });
        }


        // Validate password.

        const passwordValidation =
            validatePassword(password);


        if (!passwordValidation.valid) {

            return res.status(400).json({

                message: passwordValidation.message,

                status: "failure"
            });
        }


        // Validate confirm password.

        if (typeof confirmPassword !== "string") {

            return res.status(400).json({

                message: "Confirm password must be a string",

                status: "failure"
            });
        }


        if (password !== confirmPassword) {

            return res.status(400).json({

                message: "Password and confirm password do not match",

                status: "failure"
            });
        }


        // Check existing user.

        const existingUser = await UserModel.exists({

            email: normalizedEmail
        });


        if (existingUser) {

            return res.status(400).json({

                message: "User already exists",

                status: "failure"
            });
        }


        // Hash password.

        const hashedPassword = await bcrypt.hash(

            password,

            BCRYPT_SALT_ROUNDS
        );


        // Create user using permitted fields only.

        const newUser = await UserModel.create({

            name: normalizedName,

                email: normalizedEmail,

                password: hashedPassword,

                location: {
                    type: "Point",
                    coordinates: [
                        longitude,
                        latitude
                ]
            }
        });


        return res.status(201).json({

            message: "User signup successful",

            user: prepareUserResponse(newUser),

            status: "success"
        });

    } catch (error) {

        console.error("signupHandler error:", error.name);


        // Handle duplicate email race condition.

        if (error.code === 11000) {

            return res.status(409).json({

                message: "User already exists",

                status: "failure"
            });
        }


        if (error instanceof mongoose.Error.ValidationError) {

            return res.status(400).json({

                message: "User validation failed",

                status: "failure"
            });
        }


        return res.status(500).json({

            message: "Unable to create user. Please try again later.",

            status: "failure"
        });
    }
}


// ============================================================
// 12. LOGIN HANDLER
// ============================================================

async function loginHandler(req, res) {

    try {

        // Validate request body.

        if (!isValidRequestBody(req.body)) {

            return res.status(400).json({

                message: "Invalid request body",

                status: "Failed"
            });
        }


        const { email, password } = req.body;


        // Validate required fields.

        if (
            typeof email !== "string" ||
            typeof password !== "string"
        ) {

            return res.status(400).json({

                message: "Email and password must be strings",

                status: "Failed"
            });
        }


        if (
            email.trim() === "" ||
            password.trim() === ""
        ) {

            return res.status(400).json({

                message: "Email and password cannot be empty",

                status: "Failed"
            });
        }


        // Normalize email.

        const normalizedEmail = normalizeEmail(email);


        if (!isValidEmail(normalizedEmail)) {

            return res.status(400).json({

                message: "Invalid email format",

                status: "Failed"
            });
        }


        // Fetch user including password.

        const user = await UserModel
            .findOne({

                email: normalizedEmail
            })
            .select("+password");


        if (!user) {

            return res.status(401).json({

                message: "Invalid email or password",

                status: "Failed"
            });
        }


        // Verify password.

        const isMatch = await bcrypt.compare(

            password,

            user.password
        );


        if (!isMatch) {

            return res.status(401).json({

                message: "Invalid email or password",

                status: "Failed"
            });
        }


        // Validate JWT configuration.

        if (
            typeof process.env.SECRET_KEY !== "string" ||
            process.env.SECRET_KEY.trim() === ""
        ) {

            console.error("JWT SECRET_KEY is missing");

            return res.status(500).json({

                message: "Authentication is temporarily unavailable",

                status: "Failed"
            });
        }


        // ====================================================
        // GENERATE JWT
        // ====================================================

        /*
            The same JWT will be used by:

            1. ProtectedRouteMiddleware.js
            2. SocketAuthMiddleware.js
        */

        const authToken = await promisifiedJWTsign(

            {

                id: user._id.toString()
            },

            process.env.SECRET_KEY,

            {

                expiresIn: JWT_EXPIRATION,

                algorithm: "HS256"
            }
        );


        // ====================================================
        // SET HTTP-ONLY COOKIE
        // ====================================================

        res.cookie(

            JWT_COOKIE_NAME,

            authToken,

            {

                ...COOKIE_OPTIONS,

                maxAge: JWT_COOKIE_MAX_AGE
            }
        );


        // ====================================================
        // SUCCESS RESPONSE
        // ====================================================

        /*
            Do not return:

            - Password
            - OTP
            - OTP expiry
            - JWT
            - Internal authentication fields
        */

        return res.status(200).json({

            message: "Login successfully",

            status: "success",

            user: prepareUserResponse(user)
        });

    } catch (error) {

        console.error("loginHandler error:", error.name);

        return res.status(500).json({

            message: "Login failed. Please try again later.",

            status: "Failed"
        });
    }
}


// ============================================================
// 13. LOGOUT HANDLER
// ============================================================

async function logoutHandler(req, res) {

    try {

        // Read cookie from REQUEST, not RESPONSE.

        const token = req.cookies?.[JWT_COOKIE_NAME];


        // Always clear authentication cookie.

        clearAuthenticationCookie(res);


        // Handle already logged-out users.

        if (
            typeof token !== "string" ||
            token.trim() === ""
        ) {

            return res.status(200).json({

                message: "User is already logged out",

                status: "success"
            });
        }


        /*
            IMPORTANT:

            The frontend must disconnect its Socket.IO
            connection after successful logout.

            Clearing the cookie does not automatically
            terminate an existing WebSocket connection.

            Server-side token revocation requires
            additional session management.
        */


        return res.status(200).json({

            message: "Logout successful",

            status: "success"
        });

    } catch (error) {

        console.error("logoutHandler error:", error.name);

        return res.status(500).json({

            message: "Unable to logout. Please try again.",

            status: "failure"
        });
    }
}


// ============================================================
// 14. FORGOT PASSWORD HANDLER
// ============================================================

async function forgotPasswordHandler(req, res) {

    try {

        if (!isValidRequestBody(req.body)) {

            return res.status(400).json({

                message: "Invalid request body",

                status: "failure"
            });
        }


        const normalizedEmail =
            normalizeEmail(req.body.email);


        // Validate email.

        if (!isValidEmail(normalizedEmail)) {

            return res.status(400).json({

                message: "Please provide a valid email address",

                status: "failure"
            });
        }


        // Fetch user.

        const user = await UserModel
            .findOne({

                email: normalizedEmail
            })
            .select("+otp +otpExpiry +isOtpVerified");


        if (!user) {

            return res.status(400).json({

                status: "Failure",

                message: "User doesn't exist"
            });
        }


        // Generate secure six-digit OTP.

        const otp = otpGenerator();

        const otpExpiry = new Date(

            Date.now() + OTP_EXPIRATION
        );


        // Store OTP and reset previous verification.

        await UserModel.updateOne(

            {

                _id: user._id
            },

            {

                $set: {

                    otp,

                    otpExpiry,

                    isOtpVerified: false
                }
            }
        );


        // Send OTP email.

        try {

            await mailSender(

                otp,

                normalizedEmail
            );

        } catch (error) {

            console.error(
                "Password reset email failed:",
                error.name
            );


            // Remove only the OTP associated with
            // this failed email request.

            await UserModel.updateOne(

                {

                    _id: user._id,

                    otp,

                    otpExpiry
                },

                {

                    $unset: {

                        otp: 1,

                        otpExpiry: 1
                    },

                    $set: {

                        isOtpVerified: false
                    }
                }
            );


            return res.status(500).json({

                message: "Unable to send OTP. Please try again later.",

                status: "Failed"
            });
        }


        // Preserve the resetURL response field.

        const frontendBaseURL = (

            process.env.FRONTEND_URL ||

            "http://localhost:3000"

        ).replace(/\/+$/, "");


        return res.status(200).json({

            status: "success",

            message: "OTP sent successfully",

            resetURL:
                `${frontendBaseURL}/api/auth/resetPassword/${user._id}`
        });

    } catch (error) {

        console.error(
            "forgotPasswordHandler error:",
            error.name
        );

        return res.status(500).json({

            message: "Unable to process password reset request.",

            status: "failure"
        });
    }
}


// ============================================================
// 15. VERIFY OTP HANDLER
// ============================================================

async function verifyOtpHandler(req, res) {

    try {

        if (!isValidRequestBody(req.body)) {

            return res.status(400).json({

                message: "Invalid request body",

                status: "Failure"
            });
        }


        const { email, otp } = req.body;

        const normalizedEmail = normalizeEmail(email);


        // Validate email.

        if (!isValidEmail(normalizedEmail)) {

            return res.status(400).json({

                status: "Failure",

                message: "Invalid email address"
            });
        }


        // Validate OTP format.

        if (
            typeof otp !== "string" ||
            !OTP_REGEX.test(otp.trim())
        ) {

            return res.status(400).json({

                status: "Failure",

                message: "OTP must be a 6-digit code."
            });
        }


        const normalizedOtp = otp.trim();


        // Fetch user.

        const user = await UserModel
            .findOne({

                email: normalizedEmail
            })
            .select("+otp +otpExpiry +isOtpVerified");


        if (!user) {

            return res.status(404).json({

                status: "Failure",

                message: "No user found with this email."
            });
        }


        // Verify OTP exists.

        if (!user.otp || !user.otpExpiry) {

            return res.status(400).json({

                status: "Failure",

                message: "No OTP was requested for this user."
            });
        }


        // Verify OTP expiry.

        const expiryTime =
            new Date(user.otpExpiry).getTime();


        if (
            !Number.isFinite(expiryTime) ||
            Date.now() >= expiryTime
        ) {

            return res.status(400).json({

                status: "Failure",

                message: "OTP has expired. Please request a new one."
            });
        }


        // Verify OTP.

        if (String(user.otp) !== normalizedOtp) {

            return res.status(400).json({

                status: "Failure",

                message: "Invalid OTP. Please check the code and try again."
            });
        }


        // Atomically verify the current OTP.

        const verificationResult = await UserModel.updateOne(

            {

                _id: user._id,

                otp: normalizedOtp,

                otpExpiry: {

                    $gt: new Date()
                }
            },

            {

                $set: {

                    isOtpVerified: true
                }
            }
        );


        if (verificationResult.matchedCount !== 1) {

            return res.status(400).json({

                status: "Failure",

                message: "OTP is no longer valid."
            });
        }


        return res.status(200).json({

            status: "success",

            message: "OTP verified successfully.",

            userId: user._id
        });

    } catch (error) {

        console.error("verifyOtpHandler error:", error.name);

        return res.status(500).json({

            status: "Failure",

            message: "Internal server error during OTP verification."
        });
    }
}


// ============================================================
// 16. RESET PASSWORD HANDLER
// ============================================================

async function resetPasswordHandler(req, res) {

    try {

        const { userId } = req.params;


        // Validate user ID.

        if (
            typeof userId !== "string" ||
            !mongoose.isObjectIdOrHexString(userId)
        ) {

            return res.status(400).json({

                status: "Failure",

                message: "Invalid user ID."
            });
        }


        // Validate request body.

        if (!isValidRequestBody(req.body)) {

            return res.status(400).json({

                status: "Failure",

                message: "Invalid request body"
            });
        }


        const {

            password,

            confirmPassword,

            otp

        } = req.body;


        // Validate password.

        const passwordValidation =
            validatePassword(password);


        if (!passwordValidation.valid) {

            return res.status(400).json({

                status: "Failure",

                message: passwordValidation.message
            });
        }


        if (typeof confirmPassword !== "string") {

            return res.status(400).json({

                status: "Failure",

                message: "Confirm password is required."
            });
        }


        if (password !== confirmPassword) {

            return res.status(400).json({

                status: "Failure",

                message: "Passwords do not match."
            });
        }


        // Require proof that the requester possesses the OTP.

        if (
            typeof otp !== "string" ||
            !OTP_REGEX.test(otp.trim())
        ) {

            return res.status(400).json({

                status: "Failure",

                message: "A valid OTP is required."
            });
        }


        // Fetch user.

        const user = await UserModel
            .findById(userId)
            .select("+otp +otpExpiry +isOtpVerified");


        if (!user) {

            return res.status(404).json({

                status: "Failure",

                message: "User not found."
            });
        }


        // Ensure OTP has been verified.

        if (
            user.isOtpVerified !== true ||
            !user.otp ||
            !user.otpExpiry
        ) {

            return res.status(401).json({

                status: "Failure",

                message: "Unauthorized request. Please verify OTP first."
            });
        }


        // Verify OTP possession.

        if (String(user.otp) !== otp.trim()) {

            return res.status(401).json({

                status: "Failure",

                message: "Invalid password reset credentials."
            });
        }


        // Validate expiry.

        const expiryTime =
            new Date(user.otpExpiry).getTime();


        if (
            !Number.isFinite(expiryTime) ||
            Date.now() >= expiryTime
        ) {

            return res.status(401).json({

                status: "Failure",

                message: "Session expired. Please request a new OTP."
            });
        }


        // Hash new password.

        const hashedPassword = await bcrypt.hash(

            password,

            BCRYPT_SALT_ROUNDS
        );


        // ====================================================
        // ATOMIC PASSWORD RESET
        // ====================================================

        /*
            Only update the password if:

            1. The OTP is still valid.
            2. The OTP has been verified.
            3. The OTP has not expired.
            4. The OTP has not already been consumed.

            This prevents concurrent requests from
            successfully reusing the same OTP.
        */

        const resetResult = await UserModel.updateOne(

            {

                _id: user._id,

                otp: otp.trim(),

                isOtpVerified: true,

                otpExpiry: {

                    $gt: new Date()
                }
            },

            {

                $set: {

                    password: hashedPassword,

                    isOtpVerified: false
                },

                $unset: {

                    otp: 1,

                    otpExpiry: 1
                }
            }
        );


        if (resetResult.matchedCount !== 1) {

            return res.status(401).json({

                status: "Failure",

                message: "Password reset session is no longer valid."
            });
        }


        // Clear authentication cookie on this browser.

        clearAuthenticationCookie(res);


        return res.status(200).json({

            status: "success",

            message: "Password has been reset successfully."
        });

    } catch (error) {

        console.error(
            "resetPasswordHandler error:",
            error.name
        );

        return res.status(500).json({

            status: "Failure",

            message: "Failed to reset password."
        });
    }
}


// ============================================================
// 17. EXPORT AUTHENTICATION HANDLERS
// ============================================================

module.exports = {

    signupHandler,

    loginHandler,

    logoutHandler,

    forgotPasswordHandler,

    verifyOtpHandler,

    resetPasswordHandler,

    getMeHandler
};