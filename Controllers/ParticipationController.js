const mongoose = require("mongoose");

const ParticipationModel = require("../Models/ParticipationModel");
const ActivityModel = require("../Models/ActivityModel");

const NotificationService = require("../Services/NotificationService");

// ============================================================
// HELPER: PARTICIPATION CONTROLLER ERROR
// ============================================================

class ParticipationControllerError extends Error {

    constructor(statusCode, message) {

        super(message);

        this.name = "ParticipationControllerError";
        this.statusCode = statusCode;
    }
}


// ============================================================
// HELPER: EXECUTE NOTIFICATION SAFELY
// ============================================================

async function executeNotificationSafely(
    operationName,
    notificationOperation
) {

    try {

        return await notificationOperation();

    } catch (error) {

        console.error(
            `[NotificationService] ${operationName} failed:`,
            error
        );

        return null;
    }
}


// ============================================================
// HELPER: VALIDATE AUTHENTICATED USER
// ============================================================

function validateAuthenticatedUser(req) {

    const userId = req.user?._id;

    if (
        !userId ||
        !mongoose.isObjectIdOrHexString(userId)
    ) {

        throw new ParticipationControllerError(
            401,
            "Unauthorized access"
        );
    }

    return userId;
}


// ============================================================
// HELPER: VALIDATE ACTIVITY ID
// ============================================================

function validateActivityId(activityId) {

    if (
        activityId === undefined ||
        activityId === null
    ) {

        throw new ParticipationControllerError(
            400,
            "Activity Id is required"
        );
    }

    if (
        typeof activityId !== "string" ||
        activityId.trim() === ""
    ) {

        throw new ParticipationControllerError(
            400,
            "Activity Id can't be empty"
        );
    }

    const normalizedActivityId = activityId.trim();

    if (
        !mongoose.isObjectIdOrHexString(normalizedActivityId)
    ) {

        throw new ParticipationControllerError(
            400,
            "Invalid activity Id"
        );
    }

    return normalizedActivityId;
}


// ============================================================
// HELPER: HANDLE PARTICIPATION ERRORS
// ============================================================

function handleParticipationError(
    res,
    error,
    fallbackMessage
) {

    if (error instanceof ParticipationControllerError) {

        return res.status(error.statusCode).json({

            message: error.message,

            status: "failure"
        });
    }

    if (error.code === 11000) {

        return res.status(409).json({

            message: "Duplicate participation record detected",

            status: "failure"
        });
    }

    if (error.name === "CastError") {

        return res.status(400).json({

            message: "Invalid data provided",

            status: "failure"
        });
    }

    if (error.name === "ValidationError") {

        return res.status(400).json({

            message: "Participation validation failed",

            status: "failure"
        });
    }

    console.error("Participation operation error:", error);

    return res.status(500).json({

        message: fallbackMessage,

        status: "failure"
    });
}

// ============================================================
// JOIN ACTIVITY HANDLER
// ============================================================

async function joinActivityHandler(req, res) {

    let session;

    try {

        // =====================================================
        // 1. AUTHENTICATION
        // =====================================================

        const userId = validateAuthenticatedUser(req);


        // =====================================================
        // 2. ACTIVITY ID VALIDATION
        // =====================================================

        const normalizedActivityId = validateActivityId(
            req.params.activityId
        );


        // =====================================================
        // 3. START DATABASE SESSION
        // =====================================================

        session = await mongoose.startSession();

        let joinedParticipation = null;
        let joinedActivity = null;
        let wasRejoin = false;


        // =====================================================
        // 4. START TRANSACTION
        // =====================================================

        await session.withTransaction(async () => {

            /*
                MongoDB may retry the transaction callback.

                Reset temporary variables before each attempt.
            */

            joinedParticipation = null;
            joinedActivity = null;
            wasRejoin = false;

            const currentTime = new Date();


            // =================================================
            // 5. FETCH ACTIVITY
            // =================================================

            const activity = await ActivityModel
                .findById(normalizedActivityId)
                .session(session);


            if (!activity) {

                throw new ParticipationControllerError(
                    404,
                    "Activity not found"
                );
            }


            // =================================================
            // 6. VALIDATE ACTIVITY STATUS
            // =================================================

            if (activity.status === "closed") {

                throw new ParticipationControllerError(
                    400,
                    "This activity is closed and can't be joined"
                );
            }


            if (activity.status === "completed") {

                throw new ParticipationControllerError(
                    400,
                    "Completed activities can't be joined"
                );
            }


            if (activity.status === "cancelled") {

                throw new ParticipationControllerError(
                    400,
                    "Cancelled activities can't be joined"
                );
            }


            if (activity.status !== "active") {

                throw new ParticipationControllerError(
                    400,
                    "Activity can't be joined in its current state"
                );
            }


            // =================================================
            // 7. TIME VALIDATION
            // =================================================

            if (
                currentTime >=
                new Date(activity.registrationDeadline)
            ) {

                throw new ParticipationControllerError(
                    400,
                    "Registration deadline has passed"
                );
            }


            if (
                currentTime >=
                new Date(activity.activityDate)
            ) {

                throw new ParticipationControllerError(
                    400,
                    "Activity has already been started or passed"
                );
            }


            // =================================================
            // 8. CREATOR VALIDATION
            // =================================================

            /*
                Activity creator is automatically registered
                as a participant during activity creation.
            */

            if (
                activity.createdBy.toString() ===
                userId.toString()
            ) {

                throw new ParticipationControllerError(
                    400,
                    "Activity creator is already considered as a participant"
                );
            }


            // =================================================
            // 9. FETCH EXISTING PARTICIPATION
            // =================================================

            const existingParticipation =
                await ParticipationModel
                    .findOne({

                        userId,

                        activityId: activity._id

                    })
                    .session(session);


            if (existingParticipation) {

                if (
                    existingParticipation.status === "joined"
                ) {

                    throw new ParticipationControllerError(
                        400,
                        "You have already joined this activity"
                    );
                }


                if (
                    existingParticipation.status === "completed"
                ) {

                    throw new ParticipationControllerError(
                        400,
                        "You have already completed this activity"
                    );
                }


                if (
                    existingParticipation.status !== "cancelled"
                ) {

                    throw new ParticipationControllerError(
                        400,
                        "Participation cannot be reactivated"
                    );
                }
            }


            // =================================================
            // 10. CHECK PARTICIPANT CAPACITY
            // =================================================

            const participantCount =
                await ParticipationModel.countDocuments({

                    activityId: activity._id,

                    status: "joined"

                }).session(session);


            if (
                participantCount >= activity.maxParticipants
            ) {

                throw new ParticipationControllerError(
                    400,
                    "Maximum participant limit has been reached"
                );
            }


            // =================================================
            // 11. COMMON ACTIVITY DOCUMENT WRITE
            // =================================================

            /*
                Concurrent join and leave operations must
                modify the same activity document.

                This allows MongoDB to detect conflicting
                transactions and retry them when appropriate.
            */

            const activityWriteResult =
                await ActivityModel.updateOne(

                    {

                        _id: activity._id,

                        status: "active",

                        registrationDeadline: {
                            $gt: currentTime
                        },

                        activityDate: {
                            $gt: currentTime
                        }
                    },

                    {

                        $currentDate: {

                            updatedAt: true
                        }
                    },

                    {

                        session
                    }
                );


            if (
                activityWriteResult.matchedCount !== 1
            ) {

                throw new ParticipationControllerError(
                    409,
                    "The activity was updated by another request. Please try again."
                );
            }


            // =================================================
            // 12. CREATE OR REACTIVATE PARTICIPATION
            // =================================================

            if (
                existingParticipation &&
                existingParticipation.status === "cancelled"
            ) {

                // Reactivate previously cancelled participation.

                existingParticipation.status = "joined";

                existingParticipation.joinedAt = currentTime;

                existingParticipation.completedAt = null;

                existingParticipation.pointsAwarded = 0;


                await existingParticipation.save({

                    session
                });


                joinedParticipation = existingParticipation;

                wasRejoin = true;

            } else {

                // Create new participation.

                const participationResult =
                    await ParticipationModel.create(

                        [

                            {

                                userId,

                                activityId: activity._id,

                                status: "joined",

                                joinedAt: currentTime,

                                completedAt: null,

                                pointsAwarded: 0
                            }
                        ],

                        {

                            session
                        }
                    );


                joinedParticipation = participationResult[0];
            }


            // =================================================
            // 13. CHECK UPDATED PARTICIPANT COUNT
            // =================================================

            const updatedParticipantCount =
                await ParticipationModel.countDocuments({

                    activityId: activity._id,

                    status: "joined"

                }).session(session);


            // =================================================
            // 14. CLOSE ACTIVITY IF FULL
            // =================================================

            if (
                updatedParticipantCount >=
                activity.maxParticipants
            ) {

                activity.status = "closed";

                activity.closureReason = "full";

                activity.updatedAt = new Date();


                await activity.save({

                    session
                });
            }


            joinedActivity = activity;
        });


        // =====================================================
        // 15. TRANSACTION COMMITTED
        // =====================================================

        /*
            At this point:

            1. Participation has been saved.
            2. Participant capacity has been validated.
            3. Activity has been closed if full.
            4. MongoDB transaction has committed.

            Notification generation must happen outside
            the transaction.
        */


        // =====================================================
        // 16. CREATE REAL-TIME JOIN NOTIFICATION
        // =====================================================

        await executeNotificationSafely(

            "ACTIVITY_JOINED",

            async () => {

                return await NotificationService
                    .createActivityJoinedNotification({

                        activity: joinedActivity,

                        joiningUser: req.user
                    });
            }
        );


        // =====================================================
        // 17. SUCCESS RESPONSE
        // =====================================================

        return res.status(
            wasRejoin ? 200 : 201
        ).json({

            message:

                wasRejoin

                    ? "You have successfully rejoined the activity"

                    : "Successfully joined the activity",

            participation: joinedParticipation,

            activityStatus: joinedActivity.status,

            status: "success"
        });


    } catch (error) {

        return handleParticipationError(

            res,

            error,

            "Unable to join the activity. Please try again later"
        );


    } finally {

        if (session) {

            await session.endSession();
        }
    }
}

// ============================================================
// LEAVE ACTIVITY HANDLER
// ============================================================

async function leaveActivityHandler(req, res) {

    let session;

    try {

        // =====================================================
        // 1. AUTHENTICATION
        // =====================================================

        const userId = validateAuthenticatedUser(req);


        // =====================================================
        // 2. ACTIVITY ID VALIDATION
        // =====================================================

        const normalizedActivityId = validateActivityId(
            req.params.activityId
        );


        // =====================================================
        // 3. START DATABASE SESSION
        // =====================================================

        session = await mongoose.startSession();

        let cancelledParticipation = null;
        let updatedActivity = null;


        // =====================================================
        // 4. START TRANSACTION
        // =====================================================

        await session.withTransaction(async () => {

            cancelledParticipation = null;
            updatedActivity = null;

            const currentTime = new Date();


            // =================================================
            // 5. FETCH ACTIVITY
            // =================================================

            const activity = await ActivityModel
                .findById(normalizedActivityId)
                .session(session);


            if (!activity) {

                throw new ParticipationControllerError(
                    404,
                    "Activity not found"
                );
            }


            // =================================================
            // 6. CREATOR CANNOT LEAVE
            // =================================================

            if (
                activity.createdBy.toString() ===
                userId.toString()
            ) {

                throw new ParticipationControllerError(
                    403,
                    "Activity creator cannot leave their own activity. You can cancel the activity instead"
                );
            }


            // =================================================
            // 7. ACTIVITY STATUS VALIDATION
            // =================================================

            if (activity.status === "completed") {

                throw new ParticipationControllerError(
                    400,
                    "You can't leave a completed activity"
                );
            }


            if (activity.status === "cancelled") {

                throw new ParticipationControllerError(
                    400,
                    "You can't leave a cancelled activity"
                );
            }


            if (
                activity.status !== "active" &&
                activity.status !== "closed"
            ) {

                throw new ParticipationControllerError(
                    400,
                    "Activity cannot be left in its current state"
                );
            }


            // =================================================
            // 8. FETCH PARTICIPATION
            // =================================================

            const participation =
                await ParticipationModel
                    .findOne({

                        userId,

                        activityId: activity._id

                    })
                    .session(session);


            if (!participation) {

                throw new ParticipationControllerError(
                    404,
                    "You have not joined this activity"
                );
            }


            // =================================================
            // 9. PARTICIPATION STATUS VALIDATION
            // =================================================

            if (participation.status === "cancelled") {

                throw new ParticipationControllerError(
                    400,
                    "You have already left this activity"
                );
            }


            if (participation.status === "completed") {

                throw new ParticipationControllerError(
                    400,
                    "Completed participation cannot be cancelled"
                );
            }


            if (participation.status !== "joined") {

                throw new ParticipationControllerError(
                    400,
                    "Participation cannot be cancelled in its current state"
                );
            }


            // =================================================
            // 10. REGISTRATION DEADLINE VALIDATION
            // =================================================

            if (
                currentTime >=
                new Date(activity.registrationDeadline)
            ) {

                throw new ParticipationControllerError(
                    400,
                    "You cannot leave after registration deadline"
                );
            }


            // =================================================
            // 11. ACTIVITY START TIME VALIDATION
            // =================================================

            if (
                currentTime >=
                new Date(activity.activityDate)
            ) {

                throw new ParticipationControllerError(
                    400,
                    "You cannot leave after the activity has started"
                );
            }


            // =================================================
            // 12. COMMON ACTIVITY DOCUMENT WRITE
            // =================================================

            /*
                Both join and leave handlers update the
                activity document inside their transactions.
            */

            const activityWriteResult =
                await ActivityModel.updateOne(

                    {

                        _id: activity._id,

                        status: {
                            $in: ["active", "closed"]
                        },

                        registrationDeadline: {
                            $gt: currentTime
                        },

                        activityDate: {
                            $gt: currentTime
                        }
                    },

                    {

                        $currentDate: {

                            updatedAt: true
                        }
                    },

                    {

                        session
                    }
                );


            if (
                activityWriteResult.matchedCount !== 1
            ) {

                throw new ParticipationControllerError(
                    409,
                    "The activity was updated by another request. Please try again."
                );
            }


            // =================================================
            // 13. CANCEL PARTICIPATION
            // =================================================

            participation.status = "cancelled";


            await participation.save({

                session
            });


            cancelledParticipation = participation;


            // =================================================
            // 14. CHECK REMAINING PARTICIPANT COUNT
            // =================================================

            const remainingParticipantCount =
                await ParticipationModel.countDocuments({

                    activityId: activity._id,

                    status: "joined"

                }).session(session);


            // =================================================
            // 15. REOPEN ACTIVITY IF NECESSARY
            // =================================================

            const canReopenActivity = (

                activity.status === "closed" &&

                activity.closureReason === "full" &&

                remainingParticipantCount <
                    activity.maxParticipants &&

                Date.now() <
                    new Date(
                        activity.registrationDeadline
                    ).getTime() &&

                Date.now() <
                    new Date(
                        activity.activityDate
                    ).getTime()
            );


            if (canReopenActivity) {

                activity.status = "active";

                activity.closureReason = null;

                activity.updatedAt = new Date();


                await activity.save({

                    session
                });
            }


            updatedActivity = activity;
        });


        // =====================================================
        // 16. TRANSACTION COMMITTED
        // =====================================================

        /*
            Participation cancellation and activity reopening
            have been committed together.

            Future leave notifications should be generated
            here, outside the transaction.
        */


        // =====================================================
        // 17. SUCCESS RESPONSE
        // =====================================================

        return res.status(200).json({

            message:
                "You have successfully left the activity",

            activityStatus: updatedActivity.status,

            participation: cancelledParticipation,

            status: "success"
        });


    } catch (error) {

        return handleParticipationError(

            res,

            error,

            "Unable to leave activity. Please try again later."
        );


    } finally {

        if (session) {

            await session.endSession();
        }
    }
}

async function myJoinedActivitiesHandler(req, res) {
    try {
        if (!req.user || !req.user._id) {
            return res.status(401).json({
                message: "Unauthorized access",
                status: "failure"
            });
        }
        const userId = req.user._id;

        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(401).json({
                message: "Invalid authenticated user",
                status: "failure"
            });
        }

        const userObjectId = new mongoose.Types.ObjectId(userId);


        // =========================================================
        // 3. FIND USER'S JOINED PARTICIPATIONS
        // =========================================================
        //
        // ParticipationModel uses:
        //
        // userId
        // activityId
        // status: "joined"
        //
        // Therefore we only retrieve currently joined
        // participation records.
        //
        // =========================================================

        const participations =
            await ParticipationModel
                .find({
                    userId: userObjectId,
                    status: "joined"
                })
                .select(
                    "_id userId activityId status joinedAt"
                )
                .populate({
                    path: "activityId",
                    select: `
                        _id
                        title
                        description
                        createdBy
                        location
                        activityDate
                        activityDuration
                        registrationDeadline
                        maxParticipants
                        status
                        closureReason
                        createdAt
                        updatedAt
                    `,
                    populate: {
                        path: "createdBy",
                        select: "_id name email"
                    }
                })
                .sort({
                    joinedAt: -1
                })
                .lean();


        // =========================================================
        // 4. REMOVE INVALID ACTIVITY REFERENCES
        // =========================================================
        //
        // If an activity was deleted and the participation still
        // exists, populate() will return activityId: null.
        //
        // Such a record should not be returned as a joined activity.
        //
        // =========================================================

        const validParticipations =
            participations.filter(
                participation =>
                    participation.activityId
            );


        // =========================================================
        // 5. REMOVE COMPLETED / CANCELLED ACTIVITIES
        // =========================================================
        //
        // A participation may still have:
        //
        // status: "joined"
        //
        // while the corresponding activity has subsequently
        // become completed or cancelled.
        //
        // Those activities must NOT appear in this endpoint.
        //
        // =========================================================

        const joinedActivities =
            validParticipations
                .filter(
                    participation => {

                        const activity =
                            participation.activityId;

                        return (
                            activity.status !== "completed" &&
                            activity.status !== "cancelled"
                        );
                    }
                )
                .map(
                    participation => {

                        const activity =
                            participation.activityId;

                        return {

                            activityId:
                                activity._id,

                            title:
                                activity.title,

                            description:
                                activity.description,

                            createdBy:
                                activity.createdBy,

                            location:
                                activity.location,

                            activityDate:
                                activity.activityDate,

                            activityDuration:
                                activity.activityDuration,

                            registrationDeadline:
                                activity.registrationDeadline,

                            maxParticipants:
                                activity.maxParticipants,

                            status:
                                activity.status,

                            closureReason:
                                activity.closureReason || null,

                            createdAt:
                                activity.createdAt,

                            updatedAt:
                                activity.updatedAt,

                            // Information about the user's
                            // participation.
                            joinedAt:
                                participation.joinedAt,

                            participationStatus:
                                participation.status
                        };
                    }
                );

        return res.status(200).json({
            message: "Joined activities fetched successfully",
            count: joinedActivities.length,
            activities: joinedActivities,
            status: "success"
        });


    } catch (err) {
        console.error("My joined activities error:",err);

        if (err instanceof mongoose.Error.CastError){
            return res.status(400).json({
                message: "Invalid activity or participation data",
                status: "failure"
            });
        }

        if (err instanceof mongoose.Error.ValidationError){
            return res.status(400).json({
                message: "Participation validation failed",
                errors: Object.values(err.errors)
                    .map(error => error.message),
                status: "failure"
            });
        }

        return res.status(500).json({
            message: "Unable to fetch joined activities. Please try again later.",
            status: "failure"
        });
    }
}

async function getUpcomingScheduleHandler(req, res) {
    try {
        if (!req.user || !req.user._id) {
            return res.status(401).json({
                message: "Unauthorized access",
                status: "failure"
            });
        }

        const userId = req.user._id;

        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(401).json({
                message: "Invalid authenticated user",
                status: "failure"
            });
        }
        const userObjectId = new mongoose.Types.ObjectId(userId);

        const currentTime = new Date();

        // =========================================================
        // 4. FETCH USER'S JOINED PARTICIPATIONS
        // =========================================================
        //
        // ParticipationModel uses:
        //
        // userId
        // activityId
        // status: "joined"
        //
        // Only currently joined participations are relevant.
        //
        // =========================================================

        const participations = await ParticipationModel
                .find({
                    userId: userObjectId,
                    status: "joined"
                })
                .select(
                    "_id userId activityId status joinedAt"
                )
                .populate({
                    path: "activityId",
                    select: `
                        _id
                        title
                        description
                        createdBy
                        location
                        activityDate
                        activityDuration
                        registrationDeadline
                        maxParticipants
                        status
                        closureReason
                        createdAt
                        updatedAt
                    `,
                    populate: {
                        path: "createdBy",
                        select: "_id name email"
                    }
                })
                .lean();


        // =========================================================
        // 5. FILTER UPCOMING ACTIVITIES
        // =========================================================
        //
        // An activity is considered upcoming when:
        //
        // 1. Activity reference exists
        // 2. Activity date is in the future
        // 3. Activity is not cancelled
        // 4. Activity is not completed
        //
        // "closed" is intentionally allowed here.
        //
        // A closed activity can still be an upcoming activity
        // if registration has closed or the activity became full.
        //
        // =========================================================

        const upcomingActivities = participations
                .filter(participation => {
                    const activity = participation.activityId;

                    if (!activity) {
                        return false;
                    }

                    if (activity.status === "cancelled" || activity.status === "completed"){
                        return false;
                    }
                    if (!activity.activityDate) {
                        return false;
                    }
                    return (new Date(activity.activityDate) > currentTime);
                })
                .sort((a, b) => {
                    return (
                        new Date(a.activityId.activityDate) - new Date(b.activityId.activityDate));
                })
                .map(participation => {
                    const activity = participation.activityId;

                    return{
                        activityId: activity._id,
                        title: activity.title,
                        description: activity.description,
                        location: activity.location,
                        activityDate: activity.activityDate,
                        activityDuration: activity.activityDuration,
                        registrationDeadline: activity.registrationDeadline,
                        maxParticipants: activity.maxParticipants,
                        status: activity.status,
                        closureReason: activity.closureReason || null,
                        host: activity.createdBy?.name || "Unknown",
                        createdBy: activity.createdBy?._id || null,
                        joinedAt: participation.joinedAt
                    };
                });

        return res.status(200).json({
            message:"Upcoming schedule fetched successfully",
            count:upcomingActivities.length,
            upcomingSchedule:upcomingActivities,
            status: "success"
        });
    }catch(err){
        console.error("Get upcoming schedule error:",err);
        if (err instanceof mongoose.Error.CastError){
            return res.status(400).json({
                message: "Invalid activity or participation data",
                status: "failure"
            });
        }
        if(err instanceof mongoose.Error.ValidationError){
            return res.status(400).json({
                message: "Participation validation failed",
                errors:Object.values(err.errors)
                    .map(error => error.message),
                status: "failure"
            });
        }
        return res.status(500).json({
            message: "Unable to fetch upcoming schedule. Please try again later.",
            status: "failure"
        });
    }
}

async function getMyParticipationHandler(req, res) {

    try {

        // =========================================================
        // 1. AUTHENTICATION
        // =========================================================

        if (!req.user || !req.user._id) {
            return res.status(401).json({
                message: "Unauthorized access",
                status: "failure"
            });
        }

        // =========================================================
        // 2. STATUS FILTER
        // =========================================================

        const { status } = req.query;

        const allowedStatuses = [
            "joined",
            "completed",
            "cancelled"
        ];

        let normalizedStatus = null;

        if (status !== undefined) {

            if (
                typeof status !== "string" ||
                status.trim() === ""
            ) {
                return res.status(400).json({
                    message: "Invalid status",
                    status: "failure"
                });
            }

            normalizedStatus =
                status.trim().toLowerCase();

            if (
                !allowedStatuses.includes(
                    normalizedStatus
                )
            ) {
                return res.status(400).json({
                    message:
                        "Invalid status. Status must be joined, completed, or cancelled",
                    status: "failure"
                });
            }
        }

        // =========================================================
        // 3. BUILD QUERY
        // =========================================================
        //
        // ParticipationModel:
        //
        // userId
        // activityId
        //
        // =========================================================

        const participationQuery = {
            userId: req.user._id
        };

        if (normalizedStatus) {
            participationQuery.status =
                normalizedStatus;
        }

        // =========================================================
        // 4. FETCH PARTICIPATIONS
        // =========================================================

        const participations =
            await ParticipationModel
                .find(participationQuery)
                .populate({
                    path: "activityId"
                })
                .sort({
                    joinedAt: -1
                });

        // =========================================================
        // 5. NO RESULTS
        // =========================================================

        if (participations.length === 0) {
            return res.status(200).json({
                message: "No participations found",
                count: 0,
                participations: [],
                status: "success"
            });
        }

        // =========================================================
        // 6. DATA INTEGRITY
        // =========================================================

        const invalidParticipation =
            participations.find(
                participation =>
                    !participation.activityId
            );

        if (invalidParticipation) {

            console.error(
                "Data integrity issue: Participation references a non-existing activity",
                invalidParticipation._id
            );

            return res.status(500).json({
                message:
                    "Unable to fetch participations because one or more referenced activities no longer exist",
                status: "failure"
            });
        }

        // =========================================================
        // 7. SUCCESS
        // =========================================================

        return res.status(200).json({

            message:
                "Participations fetched successfully",

            count:
                participations.length,

            participations,

            status:
                "success"
        });

    } catch (err) {

        console.error(
            "Get my participation error:",
            err
        );

        if (err.name === "CastError") {
            return res.status(400).json({
                message:
                    "Invalid participation data",
                status: "failure"
            });
        }

        if (err.name === "ValidationError") {
            return res.status(400).json({
                message:
                    err.message,
                status: "failure"
            });
        }

        return res.status(500).json({
            message:
                "Unable to fetch your participations. Please try again later.",
            status: "failure"
        });
    }
}

async function getActivityParticipantsHandler(req, res) {

    try {

        // =========================================================
        // 1. AUTHENTICATION
        // =========================================================

        if (!req.user || !req.user._id) {
            return res.status(401).json({
                message: "Unauthorized access",
                status: "failure"
            });
        }

        // =========================================================
        // 2. ACTIVITY ID
        // =========================================================

        const { activityId } = req.params;

        if (
            activityId === undefined ||
            activityId === null
        ) {
            return res.status(400).json({
                message:
                    "Activity Id is required",
                status: "failure"
            });
        }

        if (
            typeof activityId !== "string" ||
            activityId.trim() === ""
        ) {
            return res.status(400).json({
                message:
                    "Invalid activity Id",
                status: "failure"
            });
        }

        const normalizedActivityId =
            activityId.trim();

        if (
            !mongoose.Types.ObjectId.isValid(
                normalizedActivityId
            )
        ) {
            return res.status(400).json({
                message:
                    "Invalid activity Id",
                status: "failure"
            });
        }

        // =========================================================
        // 3. FETCH ACTIVITY
        // =========================================================

        const activity =
            await ActivityModel.findById(
                normalizedActivityId
            );

        if (!activity) {
            return res.status(404).json({
                message:
                    "Activity not found",
                status: "failure"
            });
        }

        // =========================================================
        // 4. CREATOR AUTHORIZATION
        // =========================================================

        if (
            activity.createdBy.toString() !==
            req.user._id.toString()
        ) {
            return res.status(403).json({
                message:
                    "Only the activity creator can view the participant list",
                status: "failure"
            });
        }

        // =========================================================
        // 5. FETCH PARTICIPANTS
        // =========================================================
        //
        // IMPORTANT:
        //
        // ParticipationModel uses userId/activityId.
        //
        // =========================================================

        const participants =
            await ParticipationModel
                .find({
                    activityId: activity._id
                })
                .select(
                    "_id userId activityId status joinedAt completedAt pointsAwarded"
                )
                .populate({
                    path: "userId",
                    select:
                        "name email points createdAt"
                })
                .sort({
                    joinedAt: 1
                });

        // =========================================================
        // 6. NO PARTICIPANTS
        // =========================================================

        if (participants.length === 0) {
            return res.status(200).json({
                message:
                    "No participants found",
                count: 0,
                participants: [],
                status: "success"
            });
        }

        // =========================================================
        // 7. DATA INTEGRITY
        // =========================================================

        const invalidParticipant =
            participants.find(
                participant =>
                    !participant.userId
            );

        if (invalidParticipant) {

            console.error(
                "Data integrity issue: Participation references a non-existing user",
                invalidParticipant._id
            );

            return res.status(500).json({
                message:
                    "Unable to fetch participants because one or more referenced users no longer exist",
                status: "failure"
            });
        }

        // =========================================================
        // 8. SUCCESS
        // =========================================================

        return res.status(200).json({

            message:
                "Activity participants fetched successfully",

            activityId:
                activity._id,

            count:
                participants.length,

            participants,

            status:
                "success"
        });

    } catch (err) {

        console.error(
            "Get activity participants error:",
            err
        );

        if (err.name === "CastError") {
            return res.status(400).json({
                message:
                    "Invalid activity or participant data",
                status: "failure"
            });
        }

        if (err.name === "ValidationError") {
            return res.status(400).json({
                message:
                    err.message,
                status: "failure"
            });
        }

        return res.status(500).json({
            message:
                "Unable to fetch activity participants. Please try again later.",
            status: "failure"
        });
    }
}

module.exports = {
    joinActivityHandler,
    leaveActivityHandler,
    myJoinedActivitiesHandler,
    getUpcomingScheduleHandler,
    getMyParticipationHandler,
    getActivityParticipantsHandler
}