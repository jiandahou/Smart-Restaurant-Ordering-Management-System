using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using DineFlow.Api.Options;
using Xunit;

namespace DineFlow.Tests.Infrastructure;

internal sealed class SquareTestHandler : HttpMessageHandler
{
    public const string Seller = "seller-sydney";
    public const string Location = "sydney-location";
    public const string App = "sandbox-sq0idb-dineflow";
    public const string Url = "https://restaurant.test/api/payments/square/webhook";
    public const string SignatureKey = "test-webhook-signature";
    public const string Access = "opaque-test-access";
    public const string Refresh = "opaque-test-refresh";

    public int Charges;
    public int Refunds;
    public int Grants;
    public int Cancellations;
    public bool CancelUnavailable;
    public bool Timeout;
    public bool Decline;
    public string? FeeError;
    public bool RefundFeesPending;
    private long _refunded;
    private readonly Dictionary<string, object> _refunds = new();
    public bool FailRefund;
    public bool PendingRefund;
    public bool FeePending;
    public bool DifferentAmount;
    public string? Reference;
    public string? RefundId;
    public object? LatestPayment;
    public object? LatestRefund;
    public string? PaymentId;
    public string? LastGrantType;

    public static void Configure(SquareOptions options)
    {
        options.Environment = "Sandbox";
        options.ApplicationId = App;
        options.ApplicationSecret = "test-square-app-secret";
        options.RedirectUrl = "https://restaurant.test/admin/restaurants";
        options.WebhookUrl = Url;
        options.WebhookSignatureKey = SignatureKey;
        options.TokenEncryptionKey = Convert.ToBase64String(new byte[32]);
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        Assert.Equal("connect.squareupsandbox.com", request.RequestUri!.Host);
        Assert.True(request.Headers.Contains("Square-Version"));
        var path = request.RequestUri.AbsolutePath;
        var body = request.Content == null ? default : await request.Content.ReadFromJsonAsync<JsonElement>(ct);
        if (path == "/oauth2/token")
        {
            Interlocked.Increment(ref Grants);
            LastGrantType = body.GetProperty("grant_type").GetString();
            Assert.Equal("test-square-app-secret", body.GetProperty("client_secret").GetString());
            if (LastGrantType == "refresh_token") Assert.Equal(Refresh, body.GetProperty("refresh_token").GetString());
            else Assert.Equal("valid-code", body.GetProperty("code").GetString());
            return Json(new { merchant_id = Seller, access_token = Access, refresh_token = Refresh, expires_at = DateTime.UtcNow.AddDays(30) });
        }
        if (path == "/oauth2/revoke")
        {
            Assert.Equal("Client", request.Headers.Authorization?.Scheme);
            Assert.True(body.GetProperty("revoke_only_access_token").GetBoolean());
            return Json(new { success = true });
        }
        Assert.Equal("Bearer", request.Headers.Authorization?.Scheme);
        Assert.Equal(Access, request.Headers.Authorization?.Parameter);
        if (path == "/v2/locations")
        {
            object Place(string id, string merchant = Seller, string status = "ACTIVE", string currency = "AUD",
                bool card = true) => new
                {
                    id, name = "Sydney", merchant_id = merchant, currency, country = "AU", status,
                    capabilities = card ? new[] { "CREDIT_CARD_PROCESSING" } : Array.Empty<string>()
                };
            return Json(new { locations = new[] { Place(Location), Place("foreign", merchant: "other"),
                Place("closed", status: "INACTIVE"), Place("no-card", card: false), Place("us", currency: "USD") } });
        }
        if (path == "/v2/payments" && request.Method == HttpMethod.Post)
        {
            Interlocked.Increment(ref Charges);
            Assert.Equal("cnon:card-nonce-ok", body.GetProperty("source_id").GetString());
            Assert.Equal(Location, body.GetProperty("location_id").GetString());
            Assert.Equal(1000, body.GetProperty("amount_money").GetProperty("amount").GetInt64());
            Assert.Equal("AUD", body.GetProperty("amount_money").GetProperty("currency").GetString());
            Assert.Equal(25, body.GetProperty("app_fee_money").GetProperty("amount").GetInt64());
            Reference = body.GetProperty("reference_id").GetString();
            Assert.Equal("sq-" + Reference, body.GetProperty("idempotency_key").GetString());
            if (FeeError != null) return Json(new { errors = new[] { new { code = FeeError } } }, HttpStatusCode.BadRequest);
            if (Decline) return Json(new { errors = new[] { new { code = "CARD_DECLINED" } } }, HttpStatusCode.BadRequest);
            _refunded = 0;
            PaymentId = "sqpay-" + Reference;
            LatestPayment = Payment(DifferentAmount ? 50 : 1000);
            if (Timeout) throw new HttpRequestException("No response");
            return Json(new { payment = LatestPayment });
        }
        if (path == "/v2/payments/" + PaymentId) return Json(new { payment = LatestPayment });
        if (path == "/v2/payments") return Json(new { payments = LatestPayment == null ? [] : new[] { LatestPayment } });
        if (path == "/v2/payments/cancel")
        {
            Interlocked.Increment(ref Cancellations);
            Assert.Equal("sq-" + Reference, body.GetProperty("idempotency_key").GetString());
            if (CancelUnavailable) throw new HttpRequestException("Unknown cancellation outcome");
            return Json(new { });
        }
        if (path == "/v2/refunds")
        {
            Assert.Equal(HttpMethod.Post, request.Method);
            Assert.False(body.TryGetProperty("app_fee_money", out _));
            Interlocked.Increment(ref Refunds);
            Assert.Equal(PaymentId, body.GetProperty("payment_id").GetString());
            var key = body.GetProperty("idempotency_key").GetString();
            Assert.Equal("DineFlow " + key, body.GetProperty("reason").GetString());
            RefundId = "refund-" + key;
            if (_refunds.TryGetValue(RefundId, out var existing)) return Json(new { refund = existing });
            // Round the cumulative share so the final refund returns every remaining cent.
            static long Share(long amount, long fee) => (amount * fee + 500) / 1000;
            var total = _refunded + body.GetProperty("amount_money").GetProperty("amount").GetInt64();
            var appFee = Share(total, 25) - Share(_refunded, 25);
            var adjustment = Share(_refunded, 16) - Share(total, 16);
            _refunded = total;
            LatestRefund = new
            {
                id = RefundId, payment_id = PaymentId, location_id = Location, reason = "DineFlow " + key,
                status = PendingRefund ? "PENDING" : "COMPLETED", amount_money = body.GetProperty("amount_money"),
                app_fee_money = RefundFeesPending ? null : new { amount = appFee, currency = "AUD" },
                processing_fee = RefundFeesPending ? null : new[] { new { amount_money = new { amount = adjustment, currency = "AUD" } } },
                updated_at = DateTime.UtcNow
            };
            _refunds.Add(RefundId, LatestRefund);
            if (FailRefund) throw new HttpRequestException("No refund response");
            return Json(new { refund = LatestRefund });
        }
        if (path == "/v2/refunds/" + RefundId) return Json(new { refund = LatestRefund });
        if (path.StartsWith("/v2/refunds/") && _refunds.TryGetValue(path["/v2/refunds/".Length..], out var refund))
            return Json(new { refund });
        throw new InvalidOperationException("Unexpected Square call " + path);
    }

    public object Payment(int amount = 1000, string status = "COMPLETED", string location = Location,
        string source = "CARD", string currency = "AUD", DateTime? updatedAt = null) => new
    {
        id = PaymentId, reference_id = Reference, location_id = location, status, source_type = source,
        amount_money = new { amount, currency }, app_fee_money = new { amount = 25, currency = "AUD" },
        processing_fee = FeePending ? null : new[] { new { amount_money = new { amount = 16, currency = "AUD" } } },
        application_details = new { application_id = App },
        receipt_url = "https://squareup.com/receipt/test", updated_at = updatedAt ?? DateTime.UtcNow
    };

    private static HttpResponseMessage Json(object value, HttpStatusCode status = HttpStatusCode.OK) =>
        new(status) { Content = JsonContent.Create(value) };
}
