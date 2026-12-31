using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using DineFlow.Application.Authorization;
using DineFlow.Infrastructure.Menu;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Printing;
using DineFlow.Tests.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace DineFlow.Tests;

public class StarCloudPrntIntegrationTests : IAsyncLifetime
{
    private const string Root = "/api/printing/";
    private const string Cloud = Root + "cloudprnt/";
    private const string Stations = Cloud + "stations/";
    private const string Kitchen = Stations + "kitchen";
    private readonly DineFlowApiFactory api = new();
    private readonly Guid restaurant = Guid.NewGuid();
    private HttpClient staff = null!, printer = null!;
    private string path = "";

    public async Task InitializeAsync()
    {
        await api.InitializeAsync();
        if (api.ConnectionString == null) return;
        await api.UseDbAsync(async db =>
        {
            db.Restaurants.Add(FrontCounterScenario.Restaurant(restaurant, "Cloud"));
            await db.SaveChangesAsync();
        });
        staff = await api.SignInAsAsync("cloud@dineflow.test", ApplicationRoles.Staff, restaurant);
        printer = api.CreateClient();
    }

    public Task DisposeAsync() => api.DisposeAsync();

    private static async Task<JsonElement> Json(Task<HttpResponseMessage> task)
    {
        using var response = await task;
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private Task<HttpResponseMessage> Put(string key, params Guid[] categories) =>
        staff.PutAsJsonAsync(Stations + key, new
        {
            stationKey = key, name = key, stationRole = key, autoPrintEnabled = true, lockMac = true,
            paperWidthMm = 80, cutPaper = true, beepOnPrint = true, openCashDrawer = true, routingCategoryIds = categories
        });

    private async Task<string> Station(string key = "kitchen", params Guid[] categories)
    {
        using var response = await Put(key, categories);
        Assert.True(response.Headers.CacheControl?.NoStore);
        var created = await Json(Task.FromResult(response));
        Assert.True(created.GetProperty("tokenCreated").GetBoolean());
        var url = created.GetProperty("endpointPath").GetString()!;
        Assert.EndsWith(url, created.GetProperty("serverUrl").GetString());
        if (key == "kitchen") path = url;
        return url;
    }

    private Task<JsonElement> Poll(object? data = null, string? url = null) =>
        Json(printer.PostAsJsonAsync(url ?? path, data ?? new { statusCode = "200 OK" }));
    private static string Token(JsonElement poll) => poll.GetProperty("jobToken").GetString()!;
    private Task<HttpResponseMessage> Ack(string token, string code) =>
        printer.DeleteAsync($"{path}?token={token}&code={Uri.EscapeDataString(code)}");
    private async Task<JsonElement> Overview() =>
        (await Json(staff.GetAsync(Cloud + "overview"))).GetProperty("stations")[0];

    private Task Seed(int count = 1) => api.UseDbAsync(async db =>
    {
        var food = new MenuCategory { Id = foodId, RestaurantId = restaurant, Name = "Food" };
        var drinks = new MenuCategory { Id = drinksId, RestaurantId = restaurant, Name = "Drinks" };
        var rice = new MenuItem { RestaurantId = restaurant, CategoryId = food.Id, Name = "Rice" };
        var tea = new MenuItem { RestaurantId = restaurant, CategoryId = drinks.Id, Name = "Tea" };
        db.AddRange(food, drinks, rice, tea);
        for (int i = 0; i < count; i++)
        {
            var order = new Order
            {
                RestaurantId = restaurant, OrderNumber = $"B-{i}", PaymentMethod = PaymentMethod.PayAtCounter,
                OrderItems = [new OrderItem { MenuItemNameSnapshot = "米饭", MenuItemId = rice.Id }]
            };
            if (i == 0) order.OrderItems.Add(new OrderItem { MenuItemNameSnapshot = "Tea", MenuItemId = tea.Id });
            db.Orders.Add(order);
        }
        await db.SaveChangesAsync();
    });
    private readonly Guid foodId = Guid.NewGuid(), drinksId = Guid.NewGuid();

    [RequiresPostgresFact]
    public async Task ManagementRotationIsolationAndModeConflict()
    {
        var old = await Station();
        var token = old.Split('/').Last();
        Assert.Matches("^[a-f0-9]{64}$", token);
        var station = await Overview();
        Assert.Equal("awaiting-setup", station.GetProperty("cloudPrntHealth").GetString());
        Assert.Equal(token[..8], station.GetProperty("cloudPrntTokenPrefix").GetString());
        Assert.DoesNotContain(token, station.ToString());
        Assert.DoesNotContain(token, (await Json(staff.GetAsync(Root + "stations"))).ToString());
        Assert.Equal(HttpStatusCode.Forbidden, (await staff.GetAsync(Cloud + "overview?restaurantId=" + Guid.NewGuid())).StatusCode);
        var update = await Json(Put("kitchen"));
        Assert.False(update.GetProperty("tokenCreated").GetBoolean());
        Assert.Equal(JsonValueKind.Null, update.GetProperty("serverUrl").ValueKind);
        Assert.Equal(JsonValueKind.Null, update.GetProperty("endpointPath").ValueKind);
        using var rotate = await staff.PostAsJsonAsync(Kitchen + "/rotate-token", new { });
        Assert.True(rotate.Headers.CacheControl?.NoStore);
        var rotated = (await Json(Task.FromResult(rotate))).GetProperty("endpointPath").GetString()!;
        Assert.NotEqual(old, rotated);
        await Poll(url: rotated);
        foreach (var invalid in new[] { old, Root + "star-cloudprnt", Root + "star-cloudprnt/invalid" })
        {
            Assert.Equal(HttpStatusCode.Unauthorized, (await printer.PostAsJsonAsync(invalid, new { })).StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, (await printer.GetAsync(invalid)).StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, (await printer.DeleteAsync(invalid)).StatusCode);
        }
        Assert.Equal(HttpStatusCode.Conflict, (await staff.PutAsJsonAsync(Root + "stations/kitchen", new { stationKey = "kitchen" })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await staff.PostAsJsonAsync(Root + "jobs/claim",
            new { stationKey = "kitchen", clientInstanceId = "browser" })).StatusCode);
        await Json(staff.PutAsJsonAsync(Root + "stations/bar", new { stationKey = "bar" }));
        using var conflict = await Put("bar");
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        Assert.Contains("station_mode_conflict", await conflict.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.Conflict, (await Put("bar")).StatusCode);
        using var dupCreate = await staff.PutAsJsonAsync(Stations + "kitchen", new
        {
            stationKey = "kitchen", name = "Duplicate", stationRole = "kitchen",
            autoPrintEnabled = true, paperWidthMm = 80, createOnly = true
        });
        Assert.Equal(HttpStatusCode.Conflict, dupCreate.StatusCode);
        Assert.Contains("station_already_exists", await dupCreate.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.NoContent, (await staff.DeleteAsync(Kitchen)).StatusCode);
    }

    [RequiresPostgresFact]
    public async Task HandshakeMacLockMediaAndTestTicket()
    {
        await Station();
        var poll = await Poll(new { printerMAC = "aabbccddeeff" });
        Assert.Equal(4, poll.GetProperty("clientAction").GetArrayLength());
        Assert.Equal(HttpStatusCode.Forbidden, (await printer.PostAsJsonAsync(path, new { printerMAC = "000000000000" })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await printer.GetAsync(path + "?mac=000000000000")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await printer.DeleteAsync(path + "?mac=000000000000")).StatusCode);
        await Json(staff.PostAsJsonAsync(Kitchen + "/test", new { }));
        Assert.False((await Poll(new { mediaTypes = new[] { "text/plain" } })).GetProperty("jobReady").GetBoolean());
        Assert.Contains("Incompatible", (await Overview()).GetProperty("lastError").GetString());
        poll = await Poll(new { printerMAC = "AA-BB-CC-DD-EE-FF", statusCode = "410 Out of Paper", clientAction = new[]
        {
            new { request = "ClientType", result = "mC-Print3" }, new { request = "ClientVersion", result = "1.2" },
            new { request = "GetPollInterval", result = "3" },
            new { request = "Encodings", result = " TEXT/PLAIN ; application/vnd.star.starprnt" }
        }});
        Assert.False(poll.GetProperty("jobReady").GetBoolean());
        Assert.False(poll.TryGetProperty("clientAction", out _));
        var status = await Overview();
        Assert.Equal("AA:BB:CC:DD:EE:FF", status.GetProperty("cloudPrntPrinterMac").GetString());
        Assert.Equal("mC-Print3", status.GetProperty("cloudPrntModel").GetString());
        Assert.Equal("1.2", status.GetProperty("cloudPrntFirmwareVersion").GetString());
        Assert.Equal(3, status.GetProperty("cloudPrntPollIntervalSeconds").GetInt32());
        Assert.Equal("error", status.GetProperty("cloudPrntHealth").GetString());
        Assert.False((await Poll(new { printingInProgress = true })).GetProperty("jobReady").GetBoolean());
        poll = await Poll();
        var token = Token(poll);
        Assert.StartsWith("test_", token);
        Assert.Equal(token, Token(await Poll()));
        Assert.Equal("application/vnd.star.starprnt", Assert.Single(poll.GetProperty("mediaTypes").EnumerateArray()).GetString());
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Add("X-Star-Token", token);
        request.Headers.Add("Accept", "application/vnd.star.starprnt");
        using var response = await printer.SendAsync(request);
        Assert.Equal("application/vnd.star.starprnt", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(new byte[] { 27, 64 }, (await response.Content.ReadAsByteArrayAsync())[..2]);
        Assert.Equal(HttpStatusCode.Conflict, (await printer.GetAsync(path + "?token=" + token)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await staff.PostAsJsonAsync(Kitchen + "/test", new { })).StatusCode);
        Assert.False((await Poll()).GetProperty("jobReady").GetBoolean());
        Assert.Equal(HttpStatusCode.OK, (await Ack(token, "200 OK")).StatusCode);
        Assert.Equal("Completed", (await Overview()).GetProperty("lastTestStatus").GetString());
    }

    [RequiresPostgresFact]
    public async Task ConcurrentClaimFetchAndConfirmation()
    {
        await Station();
        await Seed(2);
        var polls = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Poll()));
        var token = Assert.Single(polls.Select(Token).Distinct());
        var url = path + "?token=" + token;
        foreach (var type in new[] { "text/plain", "application/vnd.escpos" })
            Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await printer.GetAsync(url + "&type=" + type)).StatusCode);
        var responses = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => printer.GetAsync(url + "&type=image%2Fpng%3Bcharset=utf-8")));
        var png = Assert.Single(responses, r => r.IsSuccessStatusCode);
        Assert.Equal(3, responses.Count(r => r.StatusCode == HttpStatusCode.Conflict));
        Assert.True(png.Headers.CacheControl?.NoStore);
        Assert.Equal("image/png", png.Content.Headers.ContentType?.MediaType);
        Assert.Equal("partial; feed=true", png.Headers.GetValues("X-Star-Cut").Single());
        Assert.Equal("1", png.Headers.GetValues("X-Star-Buzzerstartpattern").Single());
        Assert.Equal("start", png.Headers.GetValues("X-Star-CashDrawer").Single());
        var payload = new RasterPayload(await png.Content.ReadAsByteArrayAsync());
        Assert.False((await Poll(new { statusCode = "211 Paper Near End" })).GetProperty("jobReady").GetBoolean());
        Assert.Equal(HttpStatusCode.Conflict, (await staff.DeleteAsync(Kitchen)).StatusCode);
        var acks = await Task.WhenAll(Ack(token, "200 OK"), Ack(token, "201"));
        Assert.All(acks, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.True((await Json(Ack(token, "200"))).GetProperty("idempotent").GetBoolean());
        Assert.True((await Overview()).GetProperty("cloudPrntPaperLow").GetBoolean());
        await api.UseDbAsync(async db =>
        {
            var job = await db.PrintJobs.SingleAsync(j => j.State == PrintJobState.Completed);
            Assert.Equal(1, job.Attempts);
            Assert.Equal(payload.PayloadSha256, job.PayloadSha256);
            Assert.NotNull(job.TransportAttemptId);
            Assert.Equal(Guid.Parse(token), job.LastLeaseToken);
            Assert.Null(job.LeaseToken);
            Assert.Equal(1, await db.PrintJobs.CountAsync(j => j.State == PrintJobState.Pending));
        });
    }

    [RequiresPostgresFact]
    public async Task SplitRoutingDedupAndStationIsolation()
    {
        await Station("kitchen", foodId);
        var bar = await Station("bar", drinksId);
        await Seed(2);
        var token = Token(await Poll());
        Assert.Equal(token, Token(await Poll()));
        Assert.NotEqual(token, Token(await Poll(url: bar)));
        Assert.Equal(HttpStatusCode.NotFound, (await printer.GetAsync(bar + "?token=" + token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await printer.DeleteAsync(bar + "?token=" + token + "&code=200")).StatusCode);
        await api.UseDbAsync(async db =>
        {
            var jobs = await db.PrintJobs.ToListAsync();
            Assert.Equal(3, jobs.Count);
            Assert.Single(jobs, j => j.TargetStationKey == "bar");
            Assert.All(jobs, j => Assert.Equal($"auto:{j.OrderId:N}:{j.TicketRevision}:station:{j.TargetStationKey}", j.DeduplicationKey));
        });
    }

    [RequiresPostgresFact]
    public async Task FailureBeforeAndAfterFetchAndRetryLimit()
    {
        await Station();
        await Seed();
        var token = Token(await Poll());
        Assert.Equal(HttpStatusCode.OK, (await Ack(token, "410 Out of Paper")).StatusCode);
        async Task Retry(int attempts)
        {
            Assert.False((await Poll()).GetProperty("jobReady").GetBoolean());
            await api.UseDbAsync(async db =>
            {
                var job = await db.PrintJobs.SingleAsync();
                Assert.Equal(PrintJobState.Failed, job.State);
                Assert.True(job.NextAttemptAt > DateTime.UtcNow);
                job.NextAttemptAt = DateTime.UtcNow.AddMinutes(-1);
                job.Attempts = attempts;
                await db.SaveChangesAsync();
            });
            var next = Token(await Poll());
            Assert.NotEqual(token, next);
            token = next;
        }
        await Retry(1);
        (await printer.GetAsync(path + "?token=" + token)).EnsureSuccessStatusCode();
        (await Ack(token, "520 Download Timeout")).EnsureSuccessStatusCode();
        await Retry(9);
        (await Ack(token, "520")).EnsureSuccessStatusCode();
        await Check(PrintJobState.DeadLetter);
    }

    private Task Check(PrintJobState state) => api.UseDbAsync(async db =>
        Assert.Equal(state, (await db.PrintJobs.SingleAsync()).State));

    [RequiresPostgresFact]
    public async Task MediaRejected()
    {
        await Station();
        await Seed();
        (await Ack(Token(await Poll()), "510 Media Compatibility Error")).EnsureSuccessStatusCode();
        await Check(PrintJobState.DeadLetter);
    }

    [RequiresPostgresFact]
    public async Task AmbiguousErrorDoesNotRetry()
    {
        await Station();
        await Seed();
        var token = Token(await Poll());
        (await printer.GetAsync(path + "?token=" + token)).EnsureSuccessStatusCode();
        (await Ack(token, "410 Out of Paper")).EnsureSuccessStatusCode();
        await Check(PrintJobState.UnknownNeedsManualCheck);
        Assert.False((await Poll()).GetProperty("jobReady").GetBoolean());
        await api.UseDbAsync(async db =>
        {
            var job = await db.PrintJobs.SingleAsync();
            Assert.Contains("410 Out of Paper", job.LastError);
            using var reprint = await staff.PostAsJsonAsync(Root + $"orders/{job.OrderId}/reprint", new { stationKey = "kitchen" });
            Assert.Equal(HttpStatusCode.Conflict, reprint.StatusCode);
            Assert.Contains("manual_check_required", await reprint.Content.ReadAsStringAsync());
        });
    }

    [RequiresPostgresFact]
    public async Task ConcurrentTestDownloadsAndAmbiguousTestReceipt()
    {
        await Station();
        await Json(staff.PostAsJsonAsync(Kitchen + "/test", new { }));
        var token = Token(await Poll());
        var url = path + "?token=" + token;
        var responses = await Task.WhenAll(printer.GetAsync(url), printer.GetAsync(url));
        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.OK);
        var conflict = Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Conflict);
        Assert.False(conflict.Headers.Contains("X-Star-CashDrawer"));
        (await Ack(token, "unknown")).EnsureSuccessStatusCode();
        var station = await Overview();
        Assert.Equal("UnknownNeedsManualCheck", station.GetProperty("lastTestStatus").GetString());
        Assert.Equal(JsonValueKind.Null, station.GetProperty("pendingTestId").ValueKind);
    }

    [RequiresPostgresFact]
    public async Task StaleTestTicketExpiresEvenUnderContinuousPollingAndUnblocksStation()
    {
        await Station();
        await Seed();
        await Json(staff.PostAsJsonAsync(Kitchen + "/test", new { }));
        var testToken = Token(await Poll());
        (await printer.GetAsync(path + "?token=" + testToken)).EnsureSuccessStatusCode();
        // Continuous polling refreshes UpdatedAt, yet the test ticket must still expire via PendingTestRequestedAt.
        Assert.False((await Poll()).GetProperty("jobReady").GetBoolean());
        await api.UseDbAsync(async db =>
        {
            var s = await db.PrintStations.SingleAsync(x => x.StationKey == "kitchen");
            s.PendingTestRequestedAt = DateTime.UtcNow.AddMinutes(-2);
            s.UpdatedAt = DateTime.UtcNow;
            await db.SaveChangesAsync();
        });
        var next = await Poll();
        Assert.True(next.GetProperty("jobReady").GetBoolean());
        Assert.False(Token(next).StartsWith("test_"));
        var station = await Overview();
        Assert.Equal("UnknownNeedsManualCheck", station.GetProperty("lastTestStatus").GetString());
        Assert.Equal(JsonValueKind.Null, station.GetProperty("pendingTestId").ValueKind);
        Assert.Equal(HttpStatusCode.OK, (await staff.PostAsJsonAsync(Kitchen + "/test", new { })).StatusCode);
    }

    [RequiresPostgresFact]
    public async Task LostConfirmationAndLateSuccess()
    {
        await Station();
        await Seed();
        var token = Token(await Poll());
        (await printer.GetAsync(path + "?token=" + token)).EnsureSuccessStatusCode();
        await api.UseDbAsync(async db =>
        {
            (await db.PrintJobs.SingleAsync()).LeaseExpiresAt = DateTime.UtcNow.AddMinutes(-1);
            await db.SaveChangesAsync();
        });
        Assert.False((await Poll()).GetProperty("jobReady").GetBoolean());
        await Check(PrintJobState.UnknownNeedsManualCheck);
        (await Ack(token, "200 OK")).EnsureSuccessStatusCode();
        await Check(PrintJobState.Completed);
    }
}
