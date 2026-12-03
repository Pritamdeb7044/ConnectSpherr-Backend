require("dotenv").config();

const {
    sendRewardRedemptionRequestEmail
} = require("./Services/RewardMailService");


async function testRewardMail() {

    try {

        const response =
            await sendRewardRedemptionRequestEmail({

                ownerEmail:
                    process.env.REWARD_OWNER_EMAIL,

                userName:
                    "Test User",

                userEmail:
                    "testuser@example.com",

                rewardTitle:
                    "₹100 Amazon Voucher",

                voucherProvider:
                    "Amazon",

                voucherValue:
                    100,

                pointsSpent:
                    500,

                redemptionId:
                    "TEST-REDEMPTION-001",

                redeemedAt:
                    new Date().toISOString()

            });

        console.log(
            "Reward email test successful:",
            response
        );

    } catch (error) {

        console.error(
            "Reward email test failed:",
            error
        );

        process.exitCode = 1;
    }
}

testRewardMail();