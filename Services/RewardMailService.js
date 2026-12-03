const emailjs = require("@emailjs/nodejs");

async function sendRewardRedemptionRequestEmail({
    ownerEmail,
    userName,
    userEmail,
    rewardTitle,
    voucherProvider,
    voucherValue,
    pointsSpent,
    redemptionId,
    redeemedAt
}) {

    try {

        if (typeof ownerEmail !== "string" || ownerEmail.trim() === ""){
            throw new Error(
                "Reward owner email is not configured"
            );
        }


        const params = {

            // Email address of the reward owner
            owner_email: ownerEmail,
            // User who redeemed the reward
            user_name: userName,
            user_email: userEmail,
            // Reward information
            reward_title: rewardTitle,
            voucher_provider:voucherProvider,
            voucher_value:voucherValue,
            points_spent:pointsSpent,
            // Redemption information
            redemption_id:redemptionId,
            redeemed_at: new Date(redeemedAt).toLocaleString("en-IN", {
                timeZone: "Asia/Kolkata",
                day: "2-digit",
                month: "long",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hour12: true
            }) + " IST"
        };
        // console.log("Sending reward redemption request email to:",ownerEmail);

        const response = await emailjs.send(
            process.env.MAIL_SENDER_SERVICE_ID,
            process.env.REWARD_REDEMPTION_TEMPLATE_ID,
            params,
            {
                publicKey: process.env.MAIL_SENDER_PUBLIC_KEY,
                privateKey: process.env.MAIL_SENDER_PRIVATE_KEY
            }
        );
        console.log("Reward redemption request email sent:",response);
        return response;
    } catch (error) {
        console.error("Reward redemption email error:",error);
        throw error;
    }
}


module.exports = {
    sendRewardRedemptionRequestEmail
};