using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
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

public class PrintBridgeIntegrationTests : IAsyncLifetime
{
    private const string Root = "/api/printing/";
    private const string Bridge = Root + "bridge/";
    private const string Agent = Bridge + "agent/";
    private readonly DineFlowApiFactory api = new();
    private readonly Guid restaurant = Guid.NewGuid();
    private HttpClient staff = null!, agent = null!;
    private Guid device;
    private string code = "";

    private static async Task<JsonElement> Json(Task<HttpResponseMessage> task)
    {
        using var response = await task;
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    public async Task InitializeAsync()
    {
        await api.InitializeAsync();
        if (api.ConnectionString == null) return;
        await api.UseDbAsync(async db =>
        {
            db.Restaurants.Add(FrontCounterScenario.Restaurant(restaurant, "Bridge"));
            await db.SaveChangesAsync();
        });
        staff = await api.SignInAsAsync("bridge@dineflow.test", ApplicationRoles.Staff, restaurant);
        agent = api.CreateClient();
        code = (await Json(staff.PostAsJsonAsync(Bridge + "pairing-codes", new { }))).GetProperty("code").GetString()!;
        var result = await Json(agent.PostAsJsonAsync(Agent + "pair",
            new { pairingCode = code.Replace("-", " ").ToLowerInvariant(), name = "Test" }));
        device = result.GetProperty("deviceId").GetGuid();
        agent.DefaultRequestHeaders.Authorization = new("Bearer", result.GetProperty("deviceToken").GetString());
    }

    public Task DisposeAsync() => api.DisposeAsync();

    private Task<JsonElement> Station(string key, params Guid[] categories) =>
        Json(staff.PutAsJsonAsync(Bridge + "stations/" + key, new
        {
            stationKey = key, name = key, stationRole = key, autoPrintEnabled = true,
            printerHost = "127.0.0.1", printerPort = 9101, paperWidthMm = 80, cutPaper = true,
            bridgeDeviceId = device, routingCategoryIds = categories
        }));

    private Task<HttpResponseMessage> ConfigurePrinter(string? transport, string host, int? port) =>
        staff.PutAsJsonAsync(Bridge + "stations/kitchen", new
        {
            stationKey = "kitchen", name = "Kitchen", stationRole = "kitchen", autoPrintEnabled = true,
            transport, printerHost = host, printerPort = port, paperWidthMm = 80, bridgeDeviceId = device
        });

    [RequiresPostgresFact]
    public Task AndroidBluetooth() => CheckPrinter("SerialBluetooth", "AA:BB:CC:DD:EE:FF", null,
        "SerialBluetooth", 9600, "Serial AA:BB:CC:DD:EE:FF @ 9600");

    [RequiresPostgresFact]
    public Task AndroidUsb() => CheckPrinter("Usb", "0416:5011:sn123", null, "Usb", null, "USB 0416:5011:sn123");

    [RequiresPostgresFact]
    public async Task RasterTestTicket()
    {
        const string path = Root + "raster/test-ticket";
        using var anonymous = api.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsJsonAsync(path, new { })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,
            (await staff.PostAsJsonAsync(path, new { restaurantId = Guid.NewGuid() })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await staff.PostAsJsonAsync(path, new { paperWidthMm = 57 })).StatusCode);
        using var owner = await api.SignInAsAsync(DineFlowApiFactory.OwnerEmail, ApplicationRoles.PlatformOwner);
        Assert.Equal(80, (await Json(owner.PostAsJsonAsync(path, new { }))).GetProperty("paperWidthMm").GetInt32());

        foreach (var width in new[] { 58, 80 })
        {
            using var response = await staff.PostAsJsonAsync(path, new { restaurantId = restaurant, paperWidthMm = width });
            response.EnsureSuccessStatusCode();
            Assert.True(response.Headers.CacheControl?.NoStore);
            var result = await response.Content.ReadFromJsonAsync<JsonElement>();
            var bytes = result.GetProperty("payloadBase64").GetBytesFromBase64();
            Assert.Equal(width, result.GetProperty("paperWidthMm").GetInt32());
            Assert.Equal(bytes.Length, result.GetProperty("byteCount").GetInt32());
            Assert.Equal(SHA256.HashData(bytes), Convert.FromHexString(result.GetProperty("payloadSha256").GetString()!));
            Assert.Equal(new byte[] { 0x1b, 0x40 }, bytes[..2]);
            var band = bytes.AsSpan().IndexOf(new byte[] { 0x1d, 0x76, 0x30 });
            Assert.True(band >= 0);
            Assert.Equal(width == 58 ? 48 : 72, bytes[band + 4]);
        }
    }

    [RequiresPostgresFact]
    public Task SerialStation() => CheckPrinter("serialbluetooth", " COM4 ", 0, "SerialBluetooth", 9600, "Serial COM4 @ 9600");

    [RequiresPostgresFact]
    public Task UsbQueue() => CheckPrinter("USB", "star", null, "Usb", null, "USB star");

    [RequiresPostgresFact]
    public Task UsbDevice() => CheckPrinter("Usb", "/dev/usb/lp0", 0, "Usb", null, "USB /dev/usb/lp0");

    private async Task CheckPrinter(string input, string host, int? port, string transport, int? expectedPort, string display)
    {
        var station = await Json(ConfigurePrinter(input, host, port));
        Assert.Equal(transport, station.GetProperty("transport").GetString());
        Assert.Equal(transport, station.GetProperty("connectionType").GetString());
        Assert.Equal(display, station.GetProperty("printerName").GetString());
        Assert.Equal(expectedPort, station.GetProperty("printerPort").Deserialize<int?>());
        await Seed(1);
        await Json(staff.PostAsJsonAsync(Bridge + "stations/kitchen/test", new { }));
        var batch = await Claim();
        foreach (var key in new[] { "jobs", "testTickets" })
        {
            var ticket = Assert.Single(batch.GetProperty(key).EnumerateArray());
            Assert.Equal(transport, ticket.GetProperty("transport").GetString());
            Assert.Equal(host.Trim(), ticket.GetProperty("printerHost").GetString());
            Assert.Equal(expectedPort ?? 0, ticket.GetProperty("printerPort").GetInt32());
        }
    }

    [RequiresPostgresFact]
    public async Task PrinterValidation()
    {
        Assert.Equal("Tcp9100", (await Station("kitchen")).GetProperty("transport").GetString());
        Assert.Equal(9600, (await Json(ConfigurePrinter("SerialBluetooth", "COM4", null))).GetProperty("printerPort").GetInt32());
        Assert.Equal("USB POS80 Printer", (await Json(ConfigurePrinter("Usb", " POS80 Printer ", null))).GetProperty("printerName").GetString());
        foreach (var (transport, host, port) in new (string?, string, int?)[]
        {
            ("Usb", " -d", null), ("Usb", "star", 1), ("Usb", "star\n", null),
            ("SerialBluetooth", "-p", 9600), ("SerialBluetooth", "COM4", 1199),
            ("SerialBluetooth", "COM4", 921601), ("Other", "star", 9100),
            (null, "localhost", null), ("Tcp9100", "bad host", 9100), ("Tcp9100", "localhost", 65536)
        })
        {
            using var response = await ConfigurePrinter(transport, host, port);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        }
        using var duplicate = await staff.PutAsJsonAsync(Bridge + "stations/kitchen", new
        {
            stationKey = "kitchen", name = "Duplicate Kitchen", stationRole = "kitchen", autoPrintEnabled = true,
            transport = "Tcp9100", printerHost = "127.0.0.1", printerPort = 9101, paperWidthMm = 80,
            bridgeDeviceId = device, createOnly = true
        });
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        Assert.Equal("station_key_exists", (await duplicate.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("code").GetString());
    }

    private Task<JsonElement> Claim() => Json(agent.PostAsJsonAsync(Agent + "jobs/claim", new { maxJobs = 10 }));

    private Task Seed(int count, bool split = false) => api.UseDbAsync(async db =>
    {
        var food = new MenuCategory { RestaurantId = restaurant, Name = "Food" };
        var drinks = new MenuCategory { RestaurantId = restaurant, Name = "Drinks" };
        if (split)
        {
            await Station("kitchen", food.Id);
            await Station("bar", drinks.Id);
        }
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

    [RequiresPostgresFact]
    public async Task PairingAuthenticationAndTestTicket()
    {
        using var anonymous = api.CreateClient();
        var pair = Agent + "pair";
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsJsonAsync(pair, new { pairingCode = code, name = "Duplicate" })).StatusCode);
        var second = await Json(staff.PostAsJsonAsync(Bridge + "pairing-codes", new { }));
        await api.UseDbAsync(async db =>
        {
            var row = await db.PrintBridgePairingCodes.SingleAsync(x => x.UsedAt == null);
            row.ExpiresAt = DateTime.UtcNow.AddMinutes(-1);
            await db.SaveChangesAsync();
        });
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsJsonAsync(pair,
            new { pairingCode = second.GetProperty("code"), name = "Expired" })).StatusCode);
        var heartbeat = Agent + "heartbeat";
        foreach (var client in new[] { anonymous, staff })
            Assert.Equal(HttpStatusCode.Unauthorized, (await client.PostAsJsonAsync(heartbeat, new { })).StatusCode);
        anonymous.DefaultRequestHeaders.Authorization = new("Bearer", new string('F', 64));
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsJsonAsync(heartbeat, new { })).StatusCode);
        await Station("kitchen");
        var beat = await Json(agent.PostAsJsonAsync(heartbeat, new { }));
        Assert.True(beat.GetProperty("assignedStations")[0].GetProperty("bridgeOnline").GetBoolean());
        var overview = await Json(staff.GetAsync(Bridge + "overview"));
        Assert.DoesNotContain("deviceToken", overview.ToString(), StringComparison.OrdinalIgnoreCase);
        var test = await Json(staff.PostAsJsonAsync(Bridge + "stations/kitchen/test", new { }));
        var id = test.GetProperty("testId").GetGuid();
        Assert.Equal(id, (await Claim()).GetProperty("testTickets")[0].GetProperty("testId").GetGuid());
        Assert.Empty((await Claim()).GetProperty("testTickets").EnumerateArray());
        await Json(agent.PostAsJsonAsync(Agent + $"tests/{id}/status", new { status = "Completed" }));
        Assert.Equal("Completed", (await Json(staff.GetAsync(Root + "stations"))).GetProperty("stations")[0].GetProperty("lastTestStatus").GetString());
        Assert.Equal(HttpStatusCode.NoContent, (await staff.DeleteAsync(Bridge + "devices/" + device)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await agent.PostAsJsonAsync(heartbeat, new { })).StatusCode);
    }

    [RequiresPostgresFact]
    public async Task SplitDedupAndPreview()
    {
        await Seed(2, true);
        var jobs = (await Claim()).GetProperty("jobs").EnumerateArray().ToArray();
        Assert.Equal(3, jobs.Length);
        var bar = Assert.Single(jobs, j => j.GetProperty("stationKey").GetString() == "bar");
        var same = jobs.Where(j => j.GetProperty("orderId").GetGuid() == bar.GetProperty("orderId").GetGuid()).ToList();
        Assert.Equal(2, same.Count);
        Assert.NotEqual(same[0].GetProperty("payloadSha256").GetString(), same[1].GetProperty("payloadSha256").GetString());
        Assert.Empty((await Claim()).GetProperty("jobs").EnumerateArray());
        var preview = await staff.GetAsync(Root + $"jobs/{bar.GetProperty("jobId")}/raster-preview");
        Assert.Equal("image/png", preview.Content.Headers.ContentType!.MediaType);
        Assert.Equal(new byte[] { 137, 80, 78, 71 }, (await preview.Content.ReadAsByteArrayAsync())[..4]);
        await api.UseDbAsync(async db => Assert.All(await db.PrintJobs.ToListAsync(),
            j => Assert.Equal($"auto:{j.OrderId:N}:{j.TicketRevision}:station:{j.TargetStationKey}", j.DeduplicationKey)));
    }

    [RequiresPostgresFact]
    public async Task LeaseSweepLateAckAndResolution()
    {
        await Station("kitchen");
        await Seed(6);
        var jobs = (await Claim()).GetProperty("jobs").EnumerateArray().ToArray();
        Assert.Equal(6, jobs.Length);
        Guid Id(int i) => jobs[i].GetProperty("jobId").GetGuid();
        Task<JsonElement> Status(int i, string status) => Json(agent.PostAsJsonAsync(Agent + $"jobs/{Id(i)}/status",
            new { leaseToken = jobs[i].GetProperty("leaseToken"), status }));
        for (int i = 0; i < 5; i++) await Status(i, "Sending");
        await api.UseDbAsync(async db =>
        {
            foreach (var j in await db.PrintJobs.ToListAsync()) j.LeaseExpiresAt = DateTime.UtcNow.AddSeconds(-5);
            await db.SaveChangesAsync();
        });
        var reclaimed = await Claim();
        Assert.Equal(5, reclaimed.GetProperty("unknownNeedsManualCheckCount").GetInt32());
        Assert.Equal(Id(5), Assert.Single(reclaimed.GetProperty("jobs").EnumerateArray()).GetProperty("jobId").GetGuid());
        var list = await Json(staff.GetAsync(Root + "jobs?take=1"));
        Assert.True(list.GetProperty("jobs")[0].GetProperty("requiresManualCheck").GetBoolean());
        Assert.Equal("Completed", (await Status(0, "Completed")).GetProperty("state").GetString());
        Assert.True((await Status(0, "Completed")).GetProperty("idempotent").GetBoolean());
        var retry = Root + $"jobs/{Id(1)}/retry";
        Assert.Equal(HttpStatusCode.Conflict, (await staff.PostAsJsonAsync(retry, new { })).StatusCode);
        var result = await Json(staff.PostAsJsonAsync(retry, new { confirmManualReprint = true }));
        Assert.Equal(result.GetProperty("stationId").GetGuid(), result.GetProperty("targetStationId").GetGuid());
        int index = 2;
        foreach (var action in new[] { "ConfirmPrinted", "Reprint", "Cancel" })
        {
            var id = Id(index++);
            var resolved = await Json(staff.PostAsJsonAsync(Root + $"jobs/{id}/resolve", new { action, note = "Checked" }));
            Assert.Equal(action == "ConfirmPrinted" ? "Completed" : "Cancelled", resolved.GetProperty("resolvedJob").GetProperty("state").GetString());
            if (action == "Reprint") Assert.NotEqual(id, resolved.GetProperty("reprintJob").GetProperty("id").GetGuid());
        }
    }

    [RequiresPostgresFact]
    public async Task RetryOverrideKeepsOriginalDedupKeyAndIsolatesQz()
    {
        await Station("kitchen");
        await Station("bar");
        var qz = Root + "stations/browser";
        await Json(staff.PutAsJsonAsync(qz, new { stationKey = "browser", autoPrintEnabled = true }));
        await Seed(1);
        var bridgeJobs = (await Claim()).GetProperty("jobs").EnumerateArray().ToList();
        Assert.Equal(2, bridgeJobs.Count);
        var kitchen = Assert.Single(bridgeJobs, j => j.GetProperty("stationKey").GetString() == "kitchen");
        var id = kitchen.GetProperty("jobId").GetGuid();
        var browser = await Json(staff.PostAsJsonAsync(Root + "jobs/claim",
            new { stationKey = "browser", clientInstanceId = "browser-1" }));
        Assert.Equal(JsonValueKind.Null, Assert.Single(browser.GetProperty("jobs").EnumerateArray()).GetProperty("targetStationId").ValueKind);
        var failed = await Json(agent.PostAsJsonAsync(Agent + $"jobs/{id}/status",
            new { status = "Failed", bytesSent = 0, leaseToken = kitchen.GetProperty("leaseToken") }));
        Assert.Equal("Failed", failed.GetProperty("state").GetString());
        Assert.Empty((await Claim()).GetProperty("jobs").EnumerateArray());
        await Json(staff.PostAsJsonAsync(Root + $"jobs/{id}/retry", new { stationKey = "bar" }));
        var moved = Assert.Single((await Claim()).GetProperty("jobs").EnumerateArray());
        Assert.Equal(id, moved.GetProperty("jobId").GetGuid());
        Assert.Equal("bar", moved.GetProperty("stationKey").GetString());
        Assert.Empty((await Claim()).GetProperty("jobs").EnumerateArray());
    }

    [RequiresPostgresFact]
    public async Task ExplicitUnknownRequiresMatchingAttemptAndDoesNotAutoRetry()
    {
        await Station("kitchen");
        await Seed(1);
        var job = Assert.Single((await Claim()).GetProperty("jobs").EnumerateArray());
        var id = job.GetProperty("jobId").GetGuid();
        var url = Agent + $"jobs/{id}/status";
        var leaseToken = job.GetProperty("leaseToken").GetGuid();
        var attempt = Guid.NewGuid();
        await Json(agent.PostAsJsonAsync(url, new { status = "Sending", leaseToken, transportAttemptId = attempt }));
        Assert.Equal(HttpStatusCode.Conflict, (await agent.PostAsJsonAsync(url,
            new { status = "Failed", leaseToken, bytesSent = 12 })).StatusCode);
        await Json(agent.PostAsJsonAsync(url, new { status = "UnknownNeedsManualCheck", leaseToken, bytesSent = 12 }));
        Assert.Empty((await Claim()).GetProperty("jobs").EnumerateArray());
        Task<HttpResponseMessage> Complete(Guid transportAttemptId) => agent.PostAsJsonAsync(url,
            new { status = "Completed", leaseToken = Guid.NewGuid(), transportAttemptId });
        Assert.Equal(HttpStatusCode.Conflict, (await Complete(Guid.NewGuid())).StatusCode);
        Assert.Equal("Completed", (await Json(Complete(attempt))).GetProperty("state").GetString());
        Assert.True((await Json(Complete(attempt))).GetProperty("idempotent").GetBoolean());
    }
}
