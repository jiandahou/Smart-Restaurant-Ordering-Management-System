namespace DineFlow.Api.Services;

public static class PlatformFeeCalculator
{
    // Square's AUD application fee tiers. Reject an unsupported fee before
    // tokenisation so checkout never silently changes the restaurant agreement.
    // https://developer.squareup.com/docs/payments-api/take-payments-and-collect-fees
    public static bool IsSupportedSquareAudFee(long amountCents, long feeCents) =>
        feeCents >= 0 && feeCents <= amountCents * (amountCents < 800 ? 0.60m : 0.90m);

    public static long CalculateOrderFee(long amountCents, int feeBasisPoints)
    {
        if (amountCents <= 1 || feeBasisPoints <= 0)
        {
            return 0;
        }

        var calculated = decimal.Round(
            amountCents * feeBasisPoints / 10_000m,
            0,
            MidpointRounding.AwayFromZero);

        // Stripe requires an application fee to be lower than the charge amount.
        return Math.Min((long)calculated, amountCents - 1);
    }
}
