const mongoose = require("mongoose");

const locationSchema = new mongoose.Schema({

    type: {
        type: String,
        enum: {
            values: ["Point"],
            message: "Location type must be Point"
        },
        required: [true, "Location type is required"],
        default: "Point"
    },

    coordinates: {
        type: [Number],
        required: [true, "Location coordinates are required"],
        default: undefined,
        validate: {
            validator: function (coordinates) {

                // Coordinates must be an array.
                if (!Array.isArray(coordinates)) {
                    return false;
                }

                // GeoJSON Point must contain exactly
                // longitude and latitude.
                if (coordinates.length !== 2){
                    return false;
                }

                const [longitude, latitude] = coordinates;

                // Validate coordinate types.
                if (!Number.isFinite(longitude) || !Number.isFinite(latitude)){
                    return false;
                }

                // Validate longitude range.
                if (longitude < -180 || longitude > 180){
                    return false;
                }

                // Validate latitude range.
                if (latitude < -90 || latitude > 90){
                    return false;
                }
                return true;
            },
            message: "Location must contain valid longitude and latitude coordinates"
        }
    }
}, {
    _id: false,
    id: false
});

const userSchemaRules = {
    name: {
        type: String,
        required: [true, "name is required"],
        trim: true
    },
    email: {
        type: String,
        required: [true, "Email is required"],
        unique: [true, "Email should be unique"],
        lowercase: true,
        trim: true
    },
    password: {
        type: String,
        required: [true, "Password is required"],
        minLength: 8,
    },
    location: {
        type: locationSchema,
        required: [true, "User location is required"]
    },
    locationUpdatedAt: {
        type: Date,
        default: null
    },
    locationAccuracy: {
        type:Number,
        default: null,
        validate: {
            validator: function(accuracy){
                if(accuracy === null || accuracy === undefined){
                    return true;
                }
                return(
                    Number.isFinite(accuracy) && accuracy >= 0
                );
            },
            message: "Loaction accuracy must be a valid non-negative number"
        }
    },
    notificationPreference: {
        nearbyActivities: {
            type: Boolean,
            default: true
        }
    },
    points:{
        type: Number,
        default: 0
    },
    createdAt:{
        type: Date,
        default: Date.now
    },
    updatedAt:{
        type: Date,
        default: null
    },
    lastNotificationSeenAt: {
        type: Date,
        default: null
    },
    otp: String,
    otpExpiry: Date,
}

const userSchema = new mongoose.Schema(userSchemaRules);
userSchema.index({ location: "2dsphere" });

const userModel = mongoose.model("User", userSchema);

module.exports = userModel;