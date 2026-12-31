using DineFlow.Infrastructure.Carts;
using DineFlow.Infrastructure.Identity;
using DineFlow.Infrastructure.Menu;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Restaurant;
using RestaurantEntity = DineFlow.Infrastructure.Restaurant.Restaurant;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Printing;
using DineFlow.Infrastructure.Reporting;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using DineFlow.Infrastructure.Messaging;

namespace DineFlow.Infrastructure.Persistence;

public class AppDbContext(DbContextOptions<AppDbContext> options) : IdentityDbContext<ApplicationUser>(options)
{
    public DbSet<Cart> Carts => Set<Cart>();
    public DbSet<CartItem> CartItems => Set<CartItem>();
    public DbSet<CartParticipant> CartParticipants => Set<CartParticipant>();
    public DbSet<CartMutation> CartMutations => Set<CartMutation>();
    public DbSet<Order> Orders => Set<Order>();
    public DbSet<OrderItem> OrderItems => Set<OrderItem>();
    public DbSet<OrderItemOption> OrderItemOptions => Set<OrderItemOption>();
    public DbSet<OrderStatusHistory> OrderStatusHistories => Set<OrderStatusHistory>();
    public DbSet<RestaurantPickupCounter> RestaurantPickupCounters => Set<RestaurantPickupCounter>();
    public DbSet<MenuCategory> MenuCategories => Set<MenuCategory>();
    public DbSet<MenuItem> MenuItems => Set<MenuItem>();
    public DbSet<MenuItemOptionGroup> MenuItemOptionGroups => Set<MenuItemOptionGroup>();
    public DbSet<MenuItemOption> MenuItemOptions => Set<MenuItemOption>();
    public DbSet<OutboxEmail> OutboxEmails => Set<OutboxEmail>();
    public DbSet<RestaurantTable> RestaurantTables => Set<RestaurantTable>();
    public DbSet<TableSession> TableSessions => Set<TableSession>();
    public DbSet<RestaurantEntity> Restaurants => Set<RestaurantEntity>();

    public DbSet<OrderPaymentPlan> OrderPaymentPlans => Set<OrderPaymentPlan>();
    public DbSet<PaymentSplitAllocation> PaymentSplitAllocations => Set<PaymentSplitAllocation>();
    public DbSet<Payment> Payments => Set<Payment>();
    public DbSet<PaymentRefund> PaymentRefunds => Set<PaymentRefund>();
    public DbSet<PaymentRefundItem> PaymentRefundItems => Set<PaymentRefundItem>();
    public DbSet<PaymentRefundRequest> PaymentRefundRequests => Set<PaymentRefundRequest>();
    public DbSet<PaymentRefundRequestItem> PaymentRefundRequestItems => Set<PaymentRefundRequestItem>();
    public DbSet<SquareConnection> SquareConnections => Set<SquareConnection>();
    public DbSet<SquareWebhookEvent> SquareWebhookEvents => Set<SquareWebhookEvent>();
    public DbSet<StripeWebhookEvent> StripeWebhookEvents => Set<StripeWebhookEvent>();
    public DbSet<AuditLog> AuditLogs => Set<AuditLog>();
    public DbSet<OrderEventLog> OrderEventLogs => Set<OrderEventLog>();
    public DbSet<PaymentEventLog> PaymentEventLogs => Set<PaymentEventLog>();
    public DbSet<LegalHold> LegalHolds => Set<LegalHold>();
    public DbSet<UserPasskey> UserPasskeys => Set<UserPasskey>();
    public DbSet<UserMfaSettings> UserMfaSettings => Set<UserMfaSettings>();
    public DbSet<RefreshToken> RefreshTokens => Set<RefreshToken>();
    public DbSet<PrivacyRequest> PrivacyRequests => Set<PrivacyRequest>();
    public DbSet<PrintBridgeDevice> PrintBridgeDevices => Set<PrintBridgeDevice>();
    public DbSet<PrintBridgePairingCode> PrintBridgePairingCodes => Set<PrintBridgePairingCode>();
    public DbSet<PrintJob> PrintJobs => Set<PrintJob>();
    public DbSet<PrintStation> PrintStations => Set<PrintStation>();

    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        EnsureReportLogsAreAppendOnly();
        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    public override Task<int> SaveChangesAsync(
        bool acceptAllChangesOnSuccess,
        CancellationToken cancellationToken = default)
    {
        EnsureReportLogsAreAppendOnly();
        return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
    }

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);

        builder.Entity<OutboxEmail>(entity =>
        {
            entity.Property(email => email.IdempotencyKey).HasMaxLength(200).IsRequired();
            entity.Property(email => email.Category).HasMaxLength(64).IsRequired();
            entity.Property(email => email.Recipient).HasMaxLength(320).IsRequired();
            entity.Property(email => email.Subject).HasMaxLength(300).IsRequired();
            entity.Property(email => email.LastError).HasMaxLength(2000);

            // The whole point of the key: a redelivered webhook or a double-clicked button decides
            // the same email twice, and the customer should get it once.
            entity.HasIndex(email => email.IdempotencyKey).IsUnique();

            // How the worker finds its next batch.
            entity.HasIndex(email => new { email.Status, email.NextAttemptAt });
        });

        builder.Entity<UserPasskey>(entity =>
        {
            entity.HasKey(passkey => passkey.Id);
            entity.Property(passkey => passkey.CredentialId).IsRequired();
            entity.Property(passkey => passkey.PublicKey).IsRequired();
            entity.Property(passkey => passkey.UserHandle).IsRequired();
            entity.Property(passkey => passkey.DeviceName).HasMaxLength(120);
            entity.Property(passkey => passkey.CredentialType).HasMaxLength(32);
            entity.Property(passkey => passkey.Transports).HasMaxLength(256);
            entity.HasIndex(passkey => passkey.CredentialId).IsUnique();
            entity.HasIndex(passkey => passkey.UserId);
            entity.HasOne(passkey => passkey.User)
                .WithMany()
                .HasForeignKey(passkey => passkey.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<RefreshToken>(entity =>
        {
            entity.HasKey(refreshToken => refreshToken.Id);
            entity.Property(refreshToken => refreshToken.TokenHash)
                .HasMaxLength(128)
                .IsRequired();
            entity.Property(refreshToken => refreshToken.CreatedByIp).HasMaxLength(64);
            entity.Property(refreshToken => refreshToken.RevokedByIp).HasMaxLength(64);
            entity.Property(refreshToken => refreshToken.ReplacedByTokenHash).HasMaxLength(128);
            entity.HasIndex(refreshToken => refreshToken.TokenHash).IsUnique();
            entity.HasIndex(refreshToken => refreshToken.UserId);
            entity.HasIndex(refreshToken => refreshToken.SessionId);
            entity.HasOne(refreshToken => refreshToken.User)
                .WithMany()
                .HasForeignKey(refreshToken => refreshToken.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<PrivacyRequest>(entity =>
        {
            entity.HasKey(request => request.Id);
            entity.Property(request => request.UserId).HasMaxLength(450).IsRequired();
            entity.Property(request => request.RequestType).HasMaxLength(32).IsRequired();
            entity.Property(request => request.Details).HasMaxLength(4_000).IsRequired();
            entity.Property(request => request.Status).HasMaxLength(32).IsRequired();
            entity.HasIndex(request => new { request.UserId, request.CreatedAt });
            entity.HasIndex(request => new { request.Status, request.CreatedAt });
            entity.HasOne(request => request.User).WithMany().HasForeignKey(request => request.UserId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        builder.Entity<PrintBridgeDevice>(entity =>
        {
            entity.Property(x => x.Name).HasMaxLength(160);
            entity.Property(x => x.DeviceTokenHash).HasMaxLength(64);
            entity.Property(x => x.TokenPrefix).HasMaxLength(16);
            entity.Property(x => x.Platform).HasMaxLength(80);
            entity.Property(x => x.AgentVersion).HasMaxLength(40);
            entity.Property(x => x.Hostname).HasMaxLength(160);
            entity.Property(x => x.LocalIpAddress).HasMaxLength(64);
            entity.Property(x => x.LastError).HasMaxLength(2000);
            entity.Property(x => x.CreatedByUserId).HasMaxLength(450);
            entity.HasIndex(x => x.RestaurantId);
            entity.HasIndex(x => x.DeviceTokenHash).IsUnique();
            entity.Property(x => x.IsRevoked).IsConcurrencyToken();
        });

        builder.Entity<PrintBridgePairingCode>(entity =>
        {
            entity.Property(x => x.CodeHash).HasMaxLength(64);
            entity.Property(x => x.CodeHint).HasMaxLength(16);
            entity.Property(x => x.Label).HasMaxLength(160);
            entity.Property(x => x.CreatedByUserId).HasMaxLength(450);
            entity.HasIndex(x => x.RestaurantId);
            entity.HasIndex(x => x.CodeHash).IsUnique();
            entity.Property(x => x.UsedAt).IsConcurrencyToken();
            entity.HasOne<PrintBridgeDevice>().WithMany().HasForeignKey(x => x.UsedByDeviceId).OnDelete(DeleteBehavior.SetNull);
        });

        builder.Entity<PrintStation>(entity =>
        {
            entity.Property(x => x.Mode).HasMaxLength(40).HasDefaultValue("QzTray");
            entity.Property(x => x.StationRole).HasMaxLength(60).HasDefaultValue("kitchen");
            entity.Property(x => x.Transport).HasMaxLength(40).HasDefaultValue("Qz");
            entity.Property(x => x.PrinterHost).HasMaxLength(255);
            entity.Property(x => x.PaperWidthMm).HasDefaultValue(80);
            entity.Property(x => x.CutPaper).HasDefaultValue(true);
            entity.Property(x => x.BeepOnPrint).HasDefaultValue(false);
            entity.Property(x => x.OpenCashDrawer).HasDefaultValue(false);
            entity.Property(x => x.RoutingCategoryIdsJson).HasDefaultValue("[]");
            entity.Property(x => x.PendingTestRequestedByUserId).HasMaxLength(450);
            entity.Property(x => x.LastTestStatus).HasMaxLength(40);
            entity.Property(x => x.LastTestError).HasMaxLength(2000);
            entity.HasOne(x => x.BridgeDevice).WithMany().HasForeignKey(x => x.BridgeDeviceId).OnDelete(DeleteBehavior.SetNull);
            entity.Property(x => x.PendingTestId).IsConcurrencyToken();
            entity.Property(x => x.CloudPrntTokenHash).HasMaxLength(64);
            entity.Property(x => x.CloudPrntTokenPrefix).HasMaxLength(16);
            entity.Property(x => x.CloudPrntPrinterMac).HasMaxLength(32);
            entity.Property(x => x.CloudPrntLockMac).HasDefaultValue(false);
            entity.Property(x => x.CloudPrntStatusCode).HasMaxLength(64);
            entity.Property(x => x.CloudPrntRawStatus).HasMaxLength(128);
            entity.Property(x => x.CloudPrntPaperLow).HasDefaultValue(false);
            entity.Property(x => x.CloudPrntPaperEmpty).HasDefaultValue(false);
            entity.Property(x => x.CloudPrntCoverOpen).HasDefaultValue(false);
            entity.Property(x => x.CloudPrntCutterError).HasDefaultValue(false);
            entity.Property(x => x.CloudPrntPaperJam).HasDefaultValue(false);
            entity.Property(x => x.CloudPrntPrintingInProgress).HasDefaultValue(false);
            entity.Property(x => x.CloudPrntFirmwareVersion).HasMaxLength(120);
            entity.Property(x => x.CloudPrntModel).HasMaxLength(120);
            entity.Property(x => x.CloudPrntMediaTypesJson).HasDefaultValue("[]");
            entity.HasIndex(x => x.CloudPrntTokenHash).IsUnique().HasFilter("\"CloudPrntTokenHash\" IS NOT NULL");
            entity.Property(x => x.LastTestStatus).IsConcurrencyToken();
            entity.HasKey(station => station.Id);
            entity.Property(station => station.StationKey).HasMaxLength(120).IsRequired();
            entity.Property(station => station.Name).HasMaxLength(160).IsRequired();
            entity.Property(station => station.LeaseOwner).HasMaxLength(120);
            entity.Property(station => station.QzStatus).HasMaxLength(40);
            entity.Property(station => station.PrinterStatus).HasMaxLength(80);
            entity.Property(station => station.PrinterName).HasMaxLength(240);
            entity.Property(station => station.ConnectionType).HasMaxLength(80);
            entity.Property(station => station.QzVersion).HasMaxLength(40);
            entity.Property(station => station.LastError).HasMaxLength(2_000);
            entity.HasIndex(station => new { station.RestaurantId, station.StationKey }).IsUnique();
            entity.HasIndex(station => station.LastSeenAt);
        });

        builder.Entity<PrintJob>(entity =>
        {
            entity.Property(x => x.TargetStationKey).HasMaxLength(120);
            entity.Property(x => x.TargetStationRole).HasMaxLength(60);
            entity.Property(x => x.PayloadSha256).HasMaxLength(64);
            entity.Property(x => x.ResolvedByUserId).HasMaxLength(450);
            entity.Property(x => x.ResolutionNote).HasMaxLength(2000);
            entity.HasOne<PrintStation>().WithMany().HasForeignKey(x => x.TargetStationId).OnDelete(DeleteBehavior.SetNull);
            entity.Property(x => x.State).IsConcurrencyToken();
            entity.Property(x => x.LeaseToken).IsConcurrencyToken();
            entity.Property(x => x.LeaseExpiresAt).IsConcurrencyToken();
            entity.HasKey(job => job.Id);
            entity.Property(job => job.DeduplicationKey).HasMaxLength(240).IsRequired();
            entity.Property(job => job.LastError).HasMaxLength(2_000);
            entity.Property(job => job.LastStatusDetail).HasMaxLength(2_000);
            entity.Property(job => job.CreatedByUserId).HasMaxLength(450);
            entity.HasIndex(job => job.DeduplicationKey).IsUnique();
            entity.HasIndex(job => new { job.RestaurantId, job.State, job.NextAttemptAt });
            entity.HasIndex(job => new { job.OrderId, job.TicketRevision });
            entity.HasIndex(job => job.LeaseExpiresAt);
            entity.HasOne(job => job.Order)
                .WithMany()
                .HasForeignKey(job => job.OrderId)
                .OnDelete(DeleteBehavior.Cascade);
            entity.HasOne(job => job.Station)
                .WithMany(station => station.Jobs)
                .HasForeignKey(job => job.StationId)
                .OnDelete(DeleteBehavior.SetNull);
        });

        builder.Entity<UserMfaSettings>(entity =>
        {
            entity.HasKey(settings => settings.UserId);
            entity.Property(settings => settings.TotpSecret).HasMaxLength(512);
            entity.Property(settings => settings.PreferredMethod)
                .HasMaxLength(32)
                .HasDefaultValue(MfaMethods.Totp)
                .IsRequired();
            entity.HasOne(settings => settings.User)
                .WithOne()
                .HasForeignKey<UserMfaSettings>(settings => settings.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<SquareConnection>(entity =>
        {
            entity.HasKey(seller => seller.RestaurantId);
            entity.Property(seller => seller.State).HasMaxLength(96);
            entity.Property(seller => seller.StartedByUserId).HasMaxLength(450);
            entity.HasIndex(seller => seller.State).IsUnique();
            entity.HasOne<RestaurantEntity>().WithOne()
                .HasForeignKey<SquareConnection>(seller => seller.RestaurantId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<SquareWebhookEvent>(entity =>
        {
            entity.HasKey(item => item.EventId);
            entity.Property(item => item.EventId).HasMaxLength(255);
        });

        builder.Entity<RestaurantEntity>(entity =>
        {
            entity.Property(restaurant => restaurant.LegalBusinessName).HasMaxLength(160);
            entity.Property(restaurant => restaurant.Abn).HasMaxLength(11);
            entity.Property(restaurant => restaurant.BusinessContactEmail).HasMaxLength(256);
            entity.Property(restaurant => restaurant.RefundContactEmail).HasMaxLength(256);
            entity.Property(restaurant => restaurant.CustomerSurchargeNotice).HasMaxLength(300);
            entity.Property(restaurant => restaurant.ImageUrl)
                .HasMaxLength(2048);

            entity.Property(restaurant => restaurant.OnlinePaymentProvider)
                .HasMaxLength(64).HasDefaultValue(PaymentProviders.Stripe);
            entity.ToTable(table => table.HasCheckConstraint("CK_Restaurants_OnlinePaymentProvider",
                "\"OnlinePaymentProvider\" IN ('Stripe', 'Square')"));
            entity.Property(restaurant => restaurant.SquareApplicationId).HasMaxLength(128);
            entity.Property(restaurant => restaurant.SquareMerchantId).HasMaxLength(128);
            entity.Property(restaurant => restaurant.SquareLocationId).HasMaxLength(128);
            entity.HasIndex(restaurant => restaurant.SquareMerchantId);

            entity.Property(restaurant => restaurant.StripeAccountId)
                .HasMaxLength(255);

            entity.Property(restaurant => restaurant.StripeRequirementsDueJson)
                .HasDefaultValue("[]")
                .IsRequired();

            entity.Property(restaurant => restaurant.OneTimePlatformFeeCheckoutSessionId)
                .HasMaxLength(255);

            entity.Property(restaurant => restaurant.OneTimePlatformFeePaymentIntentId)
                .HasMaxLength(255);

            entity.Property(restaurant => restaurant.OneTimePlatformFeeCheckoutUrl)
                .HasMaxLength(2_048);

            entity.Property(restaurant => restaurant.OneTimePlatformFeeIdempotencyKey)
                .HasMaxLength(255);

            entity.Property(restaurant => restaurant.PlatformStripeCustomerId).HasMaxLength(255);
            entity.Property(restaurant => restaurant.PlatformSubscriptionId).HasMaxLength(255);
            entity.Property(restaurant => restaurant.PlatformSubscriptionStatus).HasMaxLength(32);
            entity.Property(restaurant => restaurant.PlatformSubscriptionPriceId).HasMaxLength(255);
            entity.Property(restaurant => restaurant.PlatformSubscriptionCheckoutSessionId).HasMaxLength(255);
            entity.Property(restaurant => restaurant.PlatformSubscriptionCheckoutUrl).HasMaxLength(2_048);
            entity.Property(restaurant => restaurant.PlatformSubscriptionIdempotencyKey).HasMaxLength(255);

            // Subscription webhooks arrive knowing a customer or a subscription, not a restaurant.
            entity.HasIndex(restaurant => restaurant.PlatformStripeCustomerId);
            entity.HasIndex(restaurant => restaurant.PlatformSubscriptionId);

            entity.HasIndex(restaurant => restaurant.StripeAccountId)
                .IsUnique();

            // The reconciliation sweep asks for the restaurants that owe something, which is a
            // handful out of the whole platform.
            entity.HasIndex(restaurant => new
            {
                restaurant.PlatformBillingModel,
                restaurant.PlatformBillingSyncedAt,
            });

            entity.Property(restaurant => restaurant.CountryCode)
                .HasMaxLength(2)
                .HasDefaultValue("AU")
                .IsRequired();

            entity.Property(restaurant => restaurant.AcceptingOrders)
                .HasDefaultValue(true);

            entity.Property(restaurant => restaurant.OpeningHoursJson)
                .HasDefaultValue("[{\"dayOfWeek\":0,\"isOpen\":true,\"windows\":[{\"opensAt\":\"09:00\",\"closesAt\":\"21:00\"}]},{\"dayOfWeek\":1,\"isOpen\":true,\"windows\":[{\"opensAt\":\"09:00\",\"closesAt\":\"21:00\"}]},{\"dayOfWeek\":2,\"isOpen\":true,\"windows\":[{\"opensAt\":\"09:00\",\"closesAt\":\"21:00\"}]},{\"dayOfWeek\":3,\"isOpen\":true,\"windows\":[{\"opensAt\":\"09:00\",\"closesAt\":\"21:00\"}]},{\"dayOfWeek\":4,\"isOpen\":true,\"windows\":[{\"opensAt\":\"09:00\",\"closesAt\":\"21:00\"}]},{\"dayOfWeek\":5,\"isOpen\":true,\"windows\":[{\"opensAt\":\"09:00\",\"closesAt\":\"21:00\"}]},{\"dayOfWeek\":6,\"isOpen\":true,\"windows\":[{\"opensAt\":\"09:00\",\"closesAt\":\"21:00\"}]}]")
                .IsRequired();

            entity.Property(restaurant => restaurant.SpecialOpeningDaysJson)
                .HasDefaultValue("[]")
                .IsRequired();

            entity.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_Restaurants_OrderPlatformFeeBps",
                    "\"OrderPlatformFeeBps\" >= 0 AND \"OrderPlatformFeeBps\" <= 10000");
                table.HasCheckConstraint(
                    "CK_Restaurants_OneTimePlatformFeeCents",
                    "\"OneTimePlatformFeeCents\" >= 0");
                table.HasCheckConstraint(
                    "CK_Restaurants_OneTimePlatformFeeStatus",
                    "\"OneTimePlatformFeeStatus\" IN (0, 1, 2, 3)");
                table.HasCheckConstraint(
                    "CK_Restaurants_PlatformBillingModel",
                    "\"PlatformBillingModel\" IN (0, 1, 2)");
            });
        });

              builder.Entity<RestaurantTable>(entity =>
        {
            entity.HasKey(table => table.Id);

            entity.Property(table => table.TableNumber)
                .HasMaxLength(40)
                .IsRequired();

            entity.Property(table => table.QrToken)
                .HasMaxLength(64)
                .IsRequired();

            entity.HasIndex(table => table.QrToken)
                .IsUnique();

            entity.HasIndex(table => table.RestaurantId);

            entity.ToTable(table => table.HasCheckConstraint(
                "CK_RestaurantTables_QrToken_NotEmpty",
                "length(\"QrToken\") > 0"));
        });

        builder.Entity<MenuItem>(entity =>
        {
            entity.HasKey(item => item.Id);
            entity.HasIndex(item => item.RestaurantId);
            entity.HasIndex(item => item.CategoryId);
            entity.Property(item => item.Allergens).HasMaxLength(500);
            entity.Property(item => item.MayContainAllergens).HasMaxLength(500);
            entity.Property(item => item.CrossContactStatement).HasMaxLength(1_000);

            // Unconstrained "numeric" stores whatever it is given, so a price of 9.999 was kept
            // exactly while OrderItems.UnitPrice next to it rounded the same figure to 10.00. Every
            // other money column in the schema is already numeric(10,2); this one is now too, so a
            // price cannot be stored in a shape that cannot be charged.
            entity.Property(item => item.Price).HasColumnType("numeric(10,2)");

            // The dashboard widget reads only the watched items for one restaurant.
            entity.HasIndex(item => new { item.RestaurantId, item.IsWatched })
                .HasDatabaseName("IX_MenuItems_RestaurantId_IsWatched")
                .HasFilter("\"IsWatched\"");

            entity.ToTable(table =>
            {
                // Stock is opt-in: NULL means untracked, never negative when tracked.
                table.HasCheckConstraint(
                    "CK_MenuItems_StockQuantity",
                    "\"StockQuantity\" IS NULL OR \"StockQuantity\" >= 0");
            });

            entity.HasMany(item => item.OptionGroups)
                .WithOne(group => group.MenuItem)
                .HasForeignKey(group => group.MenuItemId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<MenuItemOptionGroup>(entity =>
        {
            entity.HasKey(group => group.Id);
            entity.Property(group => group.Name)
                .HasMaxLength(120)
                .IsRequired();
            entity.HasIndex(group => group.MenuItemId);
            entity.HasIndex(group => group.RestaurantId);
            entity.HasMany(group => group.Options)
                .WithOne(option => option.Group)
                .HasForeignKey(option => option.GroupId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<MenuItemOption>(entity =>
        {
            entity.HasKey(option => option.Id);
            entity.Property(option => option.Name)
                .HasMaxLength(120)
                .IsRequired();
            entity.Property(option => option.PriceAdjustment)
                .HasColumnType("numeric(10,2)");

            // Same limits as the dish's own fields, so a declaration cannot be truncated on one
            // and not the other.
            entity.Property(option => option.Allergens).HasMaxLength(500);
            entity.Property(option => option.MayContainAllergens).HasMaxLength(500);
            entity.Property(option => option.CrossContactStatement).HasMaxLength(1_000);

            entity.ToTable(table =>
            {
                // The enum is stored as a plain integer, so nothing but this stops a value that no
                // pricing rule knows what to do with. 0 Add, 1 Remove, 2 Replace.
                table.HasCheckConstraint(
                    "CK_MenuItemOptions_AdjustmentType",
                    "\"AdjustmentType\" IN (0, 1, 2)");
            });

            entity.HasIndex(option => option.GroupId);
            entity.HasIndex(option => option.MenuItemId);
            entity.HasIndex(option => option.RestaurantId);
        });

        builder.Entity<Cart>(entity =>
        {
            entity.HasKey(cart => cart.Id);

            entity.Property(cart => cart.CustomerNote)
                .HasMaxLength(4_000);

            entity.HasIndex(cart => cart.RestaurantId);
            entity.HasIndex(cart => cart.TableId);
            entity.HasIndex(cart => cart.TableSessionId);
            entity.HasIndex(cart => cart.OrderId)
                .IsUnique();
            entity.HasIndex(cart => cart.ExpiresAt);

            entity.HasIndex(cart => cart.TableId)
                .IsUnique()
                .HasDatabaseName("IX_Carts_TableId_Active")
                .HasFilter("\"Status\" = 0 AND \"TableId\" IS NOT NULL");

            entity.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_Carts_Status",
                    "\"Status\" IN (0, 1, 2)");
                table.HasCheckConstraint(
                    "CK_Carts_OrderType",
                    "\"OrderType\" IN (0, 1, 2)");
                table.HasCheckConstraint(
                    "CK_Carts_ExpiresAt",
                    "\"ExpiresAt\" > \"CreatedAt\"");
                table.HasCheckConstraint(
                    "CK_Carts_TableOrderType",
                    "\"TableId\" IS NULL OR \"OrderType\" = 0");
            });

            entity.HasOne(cart => cart.Restaurant)
                .WithMany()
                .HasForeignKey(cart => cart.RestaurantId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(cart => cart.Table)
                .WithMany()
                .HasForeignKey(cart => cart.TableId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(cart => cart.TableSession)
                .WithMany()
                .HasForeignKey(cart => cart.TableSessionId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(cart => cart.Order)
                .WithOne()
                .HasForeignKey<Cart>(cart => cart.OrderId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.HasMany(cart => cart.Items)
                .WithOne(item => item.Cart)
                .HasForeignKey(item => item.CartId)
                .OnDelete(DeleteBehavior.Cascade);

            entity.HasMany(cart => cart.Participants)
                .WithOne(participant => participant.Cart)
                .HasForeignKey(participant => participant.CartId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<CartMutation>(entity =>
        {
            entity.HasKey(mutation => mutation.Id);

            entity.Property(mutation => mutation.IdempotencyKey)
                .HasMaxLength(200)
                .IsRequired();

            // The whole mechanism. Claiming this row is what tells a retry from a first attempt,
            // so it has to be the database that decides, not a read followed by a write.
            entity.HasIndex(mutation => new { mutation.CartId, mutation.IdempotencyKey })
                .IsUnique()
                .HasDatabaseName("IX_CartMutations_CartId_IdempotencyKey");

            // Lets a sweeper clear keys belonging to carts that are long gone.
            entity.HasIndex(mutation => mutation.CreatedAt);

            entity.HasOne(mutation => mutation.Cart)
                .WithMany()
                .HasForeignKey(mutation => mutation.CartId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<CartItem>(entity =>
        {
            entity.HasKey(item => item.Id);

            entity.Property(item => item.Note)
                .HasMaxLength(2_000);

            entity.Property(item => item.SelectedOptionIds)
                .HasColumnType("uuid[]")
                .HasDefaultValueSql("ARRAY[]::uuid[]");

            entity.HasIndex(item => item.CartId);
            entity.HasIndex(item => item.MenuItemId);
            entity.HasIndex(item => new { item.CartId, item.MenuItemId });

            entity.ToTable(table => table.HasCheckConstraint(
                "CK_CartItems_Quantity",
                "\"Quantity\" > 0"));

            entity.HasOne(item => item.MenuItem)
                .WithMany()
                .HasForeignKey(item => item.MenuItemId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        builder.Entity<CartParticipant>(entity =>
        {
            entity.HasKey(participant => participant.Id);

            entity.Property(participant => participant.ParticipantTokenHash)
                .HasMaxLength(32)
                .IsFixedLength()
                .IsRequired();

            entity.Property(participant => participant.CustomerId)
                .HasMaxLength(450);

            entity.HasIndex(participant => participant.CartId);
            entity.HasIndex(participant => participant.CustomerId);
            entity.HasIndex(participant => participant.ParticipantTokenHash)
                .IsUnique();

            entity.ToTable(table => table.HasCheckConstraint(
                "CK_CartParticipants_TokenHashLength",
                "octet_length(\"ParticipantTokenHash\") = 32"));

            entity.HasOne(participant => participant.Customer)
                .WithMany()
                .HasForeignKey(participant => participant.CustomerId)
                .OnDelete(DeleteBehavior.SetNull);
        });

        builder.Entity<Order>(entity =>
        {
            entity.HasKey(order => order.Id);

            entity.Property(order => order.CustomerId)
                .HasMaxLength(450);

            // The total is summed from line prices that are already numeric(10,2). Leaving this one
            // unconstrained let it record 29.997 for three lines the same table stored as 10.00
            // each, and reports summed the unpayable figure rather than the money that moved.
            entity.Property(order => order.TotalAmount).HasColumnType("numeric(10,2)");

            // One order per cart, enforced where it cannot be raced. Filtered because orders placed
            // at the counter have no cart, and every one of those would otherwise collide on null.
            entity.HasIndex(order => order.CartId)
                .IsUnique()
                .HasFilter("\"CartId\" IS NOT NULL")
                .HasDatabaseName("IX_Orders_CartId_Unique");
            entity.Property(order => order.AcceptedCustomerTermsVersion).HasMaxLength(32);
            entity.Property(order => order.AcknowledgedPrivacyPolicyVersion).HasMaxLength(32);
            entity.Property(order => order.AcknowledgedAllergenNoticeVersion).HasMaxLength(32);
            entity.Property(order => order.LegalAcceptanceIpAddress).HasMaxLength(64);
            entity.Property(order => order.LegalAcceptanceUserAgent).HasMaxLength(512);

            // Hex-encoded SHA-256.
            entity.Property(order => order.GuestAccessTokenHash)
                .HasMaxLength(64);

            entity.Property(order => order.OrderNumber)
                .HasMaxLength(40)
                .IsRequired();

            entity.Property(order => order.TicketRevision)
                .HasDefaultValue(1);

            entity.HasIndex(order => order.RestaurantId);
            entity.HasIndex(order => order.CustomerId);
            entity.HasIndex(order => order.TableSessionId);

            entity.HasIndex(order => order.OrderNumber)
                .IsUnique();

            entity.HasIndex(order => new { order.RestaurantId, order.PickupDate, order.PickupNumber })
                .IsUnique()
                .HasDatabaseName("IX_Orders_RestaurantId_PickupDate_PickupNumber")
                .HasFilter("\"RestaurantId\" IS NOT NULL AND \"PickupDate\" IS NOT NULL AND \"PickupNumber\" IS NOT NULL");

            entity.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_Orders_PaymentMethod",
                    "\"PaymentMethod\" IN (0, 1)");
                table.HasCheckConstraint(
                    "CK_Orders_PickupNumber",
                    "\"PickupNumber\" IS NULL OR \"PickupNumber\" > 0");
                table.HasCheckConstraint(
                    "CK_Orders_PickupPair",
                    "(\"PickupDate\" IS NULL AND \"PickupNumber\" IS NULL) OR (\"PickupDate\" IS NOT NULL AND \"PickupNumber\" IS NOT NULL)");
            });

            entity.HasOne(order => order.Restaurant)
                .WithMany()
                .HasForeignKey(order => order.RestaurantId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(order => order.Table)
                .WithMany()
                .HasForeignKey(order => order.TableId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(order => order.TableSession)
                .WithMany(session => session.Orders)
                .HasForeignKey(order => order.TableSessionId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(order => order.Customer)
                .WithMany()
                .HasForeignKey(order => order.CustomerId)
                .OnDelete(DeleteBehavior.SetNull);

            entity.HasMany(order => order.OrderItems)
                .WithOne(item => item.Order)
                .HasForeignKey(item => item.OrderId)
                .OnDelete(DeleteBehavior.Cascade);
            entity.HasMany(order => order.Payments)
                .WithOne(payment => payment.Order)
                .HasForeignKey(payment => payment.OrderId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<RestaurantPickupCounter>(entity =>
        {
            entity.HasKey(counter => new { counter.RestaurantId, counter.PickupDate });

            entity.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_RestaurantPickupCounters_LastNumber",
                    "\"LastNumber\" > 0");
            });
        });

        builder.Entity<TableSession>(entity =>
        {
            entity.HasKey(session => session.Id);

            entity.HasIndex(session => session.RestaurantId);
            entity.HasIndex(session => session.TableId);
            entity.HasIndex(session => session.Status);
            entity.HasIndex(session => new { session.TableId, session.Status })
                .IsUnique()
                .HasDatabaseName("IX_TableSessions_TableId_Open")
                .HasFilter("\"Status\" = 0");

            entity.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_TableSessions_Status",
                    "\"Status\" IN (0, 1)");
                table.HasCheckConstraint(
                    "CK_TableSessions_ClosedAt",
                    "\"ClosedAt\" IS NULL OR \"ClosedAt\" >= \"OpenedAt\"");
            });

            entity.HasOne(session => session.Restaurant)
                .WithMany()
                .HasForeignKey(session => session.RestaurantId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(session => session.Table)
                .WithMany()
                .HasForeignKey(session => session.TableId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        builder.Entity<OrderItem>(entity =>
        {
            entity.HasKey(item => item.Id);
            entity.Property(item => item.MenuItemNameSnapshot).HasMaxLength(240).IsRequired();
            entity.Property(item => item.BasePriceSnapshot).HasColumnType("numeric(10,2)");
            entity.Property(item => item.AllergensSnapshot).HasMaxLength(500);
            entity.Property(item => item.MayContainAllergensSnapshot).HasMaxLength(500);
            entity.Property(item => item.CrossContactStatementSnapshot).HasMaxLength(1_000);
            entity.Property(item => item.UnitPrice).HasColumnType("numeric(10,2)");
            entity.HasIndex(item => item.OrderId);
            entity.HasMany(item => item.SelectedOptions)
                .WithOne(opt => opt.OrderItem)
                .HasForeignKey(opt => opt.OrderItemId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<OrderItemOption>(entity =>
        {
            entity.HasKey(opt => opt.Id);
            entity.Property(opt => opt.GroupNameSnapshot).HasMaxLength(120).IsRequired();
            entity.Property(opt => opt.OptionNameSnapshot).HasMaxLength(120).IsRequired();
            entity.Property(opt => opt.PriceAdjustmentSnapshot).HasColumnType("numeric(10,2)");
            entity.Property(opt => opt.AllergensSnapshot).HasMaxLength(500);
            entity.Property(opt => opt.MayContainAllergensSnapshot).HasMaxLength(500);
            entity.Property(opt => opt.CrossContactStatementSnapshot).HasMaxLength(1_000);
            entity.HasIndex(opt => opt.OrderItemId);
        });

        builder.Entity<OrderStatusHistory>(entity =>
        {
            entity.Property(history => history.Action)
                .HasMaxLength(40)
                .IsRequired();

            entity.Property(history => history.Reason)
                .HasMaxLength(1_000);

            entity.Property(history => history.ChangedByUserId)
                .HasMaxLength(450);

            entity.HasIndex(history => new { history.OrderId, history.CreatedAt });
        });

        builder.Entity<Order>().Property(o => o.PaidAmountCents).HasDefaultValue(0L);
        builder.Entity<Order>().Property(o => o.RefundedAmountCents).HasDefaultValue(0L);
        builder.Entity<Order>().Property(o => o.PaymentRevision).HasDefaultValue(0L);
        builder.Entity<OrderPaymentPlan>(entity =>
        {
            entity.HasKey(p => p.OrderId);
            entity.HasOne<Order>().WithOne().HasForeignKey<OrderPaymentPlan>(p => p.OrderId);
            entity.Property(p => p.Currency).HasMaxLength(8);
        });
        builder.Entity<PaymentSplitAllocation>(entity =>
        {
            entity.HasOne<Order>().WithMany().HasForeignKey(a => a.OrderId);
            entity.HasOne<Payment>().WithMany().HasForeignKey(a => a.PaymentId);
            entity.HasOne<OrderItem>().WithMany().HasForeignKey(a => a.OrderItemId);
            entity.HasIndex(a => new { a.OrderId, a.OrderItemId, a.UnitIndex })
                .IsUnique().HasDatabaseName("UX_SplitAllocation_ItemUnit")
                .HasFilter("\"ReleasedAt\" IS NULL AND \"OrderItemId\" IS NOT NULL");
            entity.HasIndex(a => new { a.OrderId, a.ShareIndex })
                .IsUnique().HasDatabaseName("UX_SplitAllocation_EqualShare")
                .HasFilter("\"ReleasedAt\" IS NULL AND \"ShareIndex\" IS NOT NULL");
        });

        builder.Entity<Payment>(entity =>
        {
            entity.HasKey(payment => payment.Id);
            entity.Property(p => p.RequestHash).HasMaxLength(64);
            entity.HasIndex(p => new { p.OrderId, p.ClientRequestId }).IsUnique()
                .HasDatabaseName("UX_Payments_Order_ClientRequest").HasFilter("\"ClientRequestId\" IS NOT NULL");
            entity.HasIndex(p => p.OrderId, "UX_Payments_OneHeldSplit").IsUnique()
                .HasFilter("\"ReservationStatus\" = 1");
            entity.HasIndex(p => new { p.OrderId, p.ReservationStatus })
                .HasDatabaseName("IX_Payments_Order_Reservation");
            entity.Property(payment => payment.Provider).HasMaxLength(64).IsRequired();
            entity.Property(payment => payment.ProviderCheckoutSessionId).HasMaxLength(255);
            entity.Property(payment => payment.ProviderPaymentIntentId).HasMaxLength(255);
            entity.Property(payment => payment.ProviderChargeId).HasMaxLength(255);
            entity.Property(payment => payment.ProviderReceiptUrl).HasMaxLength(2_048);
            entity.Property(payment => payment.ReceiptEmail).HasMaxLength(256);
            entity.Property(payment => payment.DisputeStatus).HasMaxLength(64);
            entity.Property(payment => payment.DisputeId).HasMaxLength(255);
            entity.Property(payment => payment.DisputeReason).HasMaxLength(120);
            entity.HasIndex(payment => payment.ProviderChargeId);
            entity.Property(payment => payment.StripeAccountId).HasMaxLength(255);
            entity.Property(payment => payment.SquareMerchantId).HasMaxLength(128);
            entity.Property(payment => payment.SquareLocationId).HasMaxLength(128);
            entity.HasIndex(payment => new { payment.Provider, payment.ProviderPaymentIntentId })
                .IsUnique().HasFilter("\"Provider\" = 'Square' AND \"ProviderPaymentIntentId\" IS NOT NULL");
            entity.Property(payment => payment.CheckoutUrl).HasMaxLength(2_048);
            entity.Property(payment => payment.IdempotencyKey).HasMaxLength(255);
            entity.Property(payment => payment.Currency).HasMaxLength(8).IsRequired();
            entity.Property(payment => payment.FailureReason).HasMaxLength(1_000);
            entity.Property(payment => payment.RecordedByUserId).HasMaxLength(450);
            entity.Property(payment => payment.TenderType).HasMaxLength(32);
            entity.Property(payment => payment.VoidedByUserId).HasMaxLength(450);
            entity.Property(payment => payment.VoidReason).HasMaxLength(1_000);
            entity.HasIndex(payment => payment.OrderId);
            entity.HasIndex(payment => payment.ProviderCheckoutSessionId);
            entity.HasIndex(payment => payment.ProviderPaymentIntentId);
            entity.HasIndex(payment => payment.IdempotencyKey).IsUnique();
            entity.HasMany(payment => payment.Refunds)
                .WithOne(refund => refund.Payment)
                .HasForeignKey(refund => refund.PaymentId)
                .OnDelete(DeleteBehavior.Cascade);
            entity.HasMany(payment => payment.RefundRequests)
                .WithOne(request => request.Payment)
                .HasForeignKey(request => request.PaymentId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<PaymentRefund>(entity =>
        {
            entity.HasKey(refund => refund.Id);
            entity.Property(refund => refund.Provider).HasMaxLength(64).IsRequired();
            entity.Property(refund => refund.ProviderRefundId).HasMaxLength(255);
            entity.Property(refund => refund.ProviderPaymentIntentId).HasMaxLength(255);
            entity.Property(refund => refund.Currency).HasMaxLength(8).IsRequired();
            entity.Property(refund => refund.Reason).HasMaxLength(1_000);
            entity.Property(refund => refund.FailureReason).HasMaxLength(1_000);
            entity.Property(refund => refund.RequestedByUserId).HasMaxLength(450);
            entity.HasIndex(refund => refund.PaymentId);
            entity.HasIndex(refund => refund.OrderId);
            entity.HasIndex(refund => refund.ProviderRefundId)
                .IsUnique()
                .HasFilter("\"ProviderRefundId\" IS NOT NULL");
            entity.HasIndex(refund => refund.ProviderPaymentIntentId);
            // Hard guarantee that two concurrent refund attempts can never both open a refund
            // against the same payment — the loser of the race hits this and is rejected.
            // Declared as a second, separately named index so the plain PaymentId lookup index above
            // is kept rather than replaced.
            entity.HasIndex([nameof(PaymentRefund.PaymentId)], "UX_PaymentRefunds_OnePendingPerPayment")
                .IsUnique()
                .HasFilter("\"Status\" = 0");
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_PaymentRefunds_AmountCents",
                "\"AmountCents\" > 0"));
            entity.HasMany(refund => refund.Items)
                .WithOne(item => item.PaymentRefund)
                .HasForeignKey(item => item.PaymentRefundId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<PaymentRefundItem>(entity =>
        {
            entity.HasKey(item => item.Id);
            entity.Property(item => item.MenuItemNameSnapshot).HasMaxLength(240).IsRequired();
            entity.Property(item => item.OptionNameSnapshot).HasMaxLength(200);
            entity.HasIndex(item => item.PaymentRefundId);
            entity.HasIndex(item => item.OrderItemId);
            entity.HasIndex(item => new { item.PaymentRefundId, item.OrderItemId }).IsUnique();
            // Reading a line's settled grain asks whether any of that line's refund allocations were
            // tagged with a modifier, which is answered from here.
            entity.HasIndex(item => new { item.OrderItemId, item.OrderItemOptionId });
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_PaymentRefundItems_Quantity", "\"Quantity\" > 0"));
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_PaymentRefundItems_AmountCents", "\"AmountCents\" > 0"));
        });

        builder.Entity<PaymentRefundRequest>(entity =>
        {
            entity.HasKey(request => request.Id);
            entity.Property(request => request.Currency).HasMaxLength(8).IsRequired();
            entity.Property(request => request.Reason).HasMaxLength(1_000);
            entity.Property(request => request.AdminNote).HasMaxLength(1_000);
            entity.Property(request => request.RequestedByUserId).HasMaxLength(450);
            entity.Property(request => request.RequesterName).HasMaxLength(200);
            entity.Property(request => request.RequesterEmail).HasMaxLength(256);
            entity.Property(request => request.ReviewedByUserId).HasMaxLength(450);
            entity.HasIndex(request => request.OrderId);
            entity.HasIndex(request => request.PaymentId);
            entity.HasIndex(request => request.PaymentRefundId);
            entity.HasIndex(request => request.RestaurantId);
            entity.HasIndex(request => request.Status);
            entity.HasOne(request => request.Order)
                .WithMany(order => order.RefundRequests)
                .HasForeignKey(request => request.OrderId)
                .OnDelete(DeleteBehavior.Cascade);
            entity.HasOne(request => request.PaymentRefund)
                .WithMany()
                .HasForeignKey(request => request.PaymentRefundId)
                .OnDelete(DeleteBehavior.SetNull);
            entity.HasMany(request => request.Items)
                .WithOne(item => item.PaymentRefundRequest)
                .HasForeignKey(item => item.PaymentRefundRequestId)
                .OnDelete(DeleteBehavior.Cascade);
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_PaymentRefundRequests_RequestedAmountCents",
                "\"RequestedAmountCents\" > 0"));
        });

        builder.Entity<PaymentRefundRequestItem>(entity =>
        {
            entity.HasKey(item => item.Id);
            entity.Property(item => item.MenuItemNameSnapshot).HasMaxLength(240).IsRequired();
            entity.Property(item => item.OptionNameSnapshot).HasMaxLength(200);
            entity.HasIndex(item => item.PaymentRefundRequestId);
            entity.HasIndex(item => item.OrderItemId);
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_PaymentRefundRequestItems_Quantity", "\"Quantity\" > 0"));
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_PaymentRefundRequestItems_AmountCents", "\"AmountCents\" > 0"));
        });

        builder.Entity<AuditLog>(entity =>
        {
            entity.HasKey(log => log.Id);
            entity.Property(log => log.ActorUserId).HasMaxLength(450);
            entity.Property(log => log.ActorEmail).HasMaxLength(256);
            entity.Property(log => log.ActorRoles).HasMaxLength(300);
            entity.Property(log => log.ActorType).HasMaxLength(32);
            entity.Property(log => log.Source).HasMaxLength(64);
            entity.Property(log => log.CorrelationId).HasMaxLength(120);
            entity.Property(log => log.Action).HasMaxLength(120).IsRequired();
            entity.Property(log => log.EntityType).HasMaxLength(80).IsRequired();
            entity.Property(log => log.EntityId).HasMaxLength(120);
            entity.Property(log => log.Summary).HasMaxLength(700);
            entity.Property(log => log.IpAddress).HasMaxLength(64);
            entity.Property(log => log.UserAgent).HasMaxLength(512);
            entity.HasIndex(log => new { log.RestaurantId, log.CreatedAt });
            entity.HasIndex(log => log.ActorUserId);
            entity.HasIndex(log => log.Action);
            entity.HasIndex(log => log.CorrelationId);
            entity.HasIndex(log => new { log.EntityType, log.EntityId });
        });

        builder.Entity<OrderEventLog>(entity =>
        {
            entity.HasKey(log => log.Id);
            entity.Property(log => log.OrderNumber).HasMaxLength(80).IsRequired();
            entity.Property(log => log.ActorUserId).HasMaxLength(450);
            entity.Property(log => log.ActorDisplayName).HasMaxLength(256);
            entity.Property(log => log.ActorRoles).HasMaxLength(300);
            entity.Property(log => log.ActorType).HasMaxLength(32);
            entity.Property(log => log.Source).HasMaxLength(64);
            entity.Property(log => log.CorrelationId).HasMaxLength(120);
            entity.Property(log => log.EventType).HasMaxLength(120).IsRequired();
            entity.Property(log => log.Message).HasMaxLength(700).IsRequired();
            entity.HasIndex(log => new { log.RestaurantId, log.CreatedAt });
            entity.HasIndex(log => new { log.OrderId, log.CreatedAt });
            entity.HasIndex(log => log.EventType);
            entity.HasIndex(log => log.CorrelationId);
        });

        builder.Entity<PaymentEventLog>(entity =>
        {
            entity.HasKey(log => log.Id);
            entity.Property(log => log.OrderNumber).HasMaxLength(80);
            entity.Property(log => log.Provider).HasMaxLength(64).IsRequired();
            entity.Property(log => log.EventType).HasMaxLength(120).IsRequired();
            entity.Property(log => log.ProviderEventId).HasMaxLength(255);
            entity.Property(log => log.Status).HasMaxLength(80);
            entity.Property(log => log.Currency).HasMaxLength(8);
            entity.Property(log => log.Message).HasMaxLength(700).IsRequired();
            entity.Property(log => log.ActorUserId).HasMaxLength(450);
            entity.Property(log => log.ActorDisplayName).HasMaxLength(256);
            entity.Property(log => log.ActorRoles).HasMaxLength(300);
            entity.Property(log => log.ActorType).HasMaxLength(32);
            entity.Property(log => log.Source).HasMaxLength(64);
            entity.Property(log => log.CorrelationId).HasMaxLength(120);
            entity.HasIndex(log => new { log.RestaurantId, log.CreatedAt });
            entity.HasIndex(log => new { log.OrderId, log.CreatedAt });
            entity.HasIndex(log => new { log.PaymentId, log.CreatedAt });
            entity.HasIndex(log => log.PaymentRefundId);
            entity.HasIndex(log => log.EventType);
            entity.HasIndex(log => log.ProviderEventId);
            entity.HasIndex(log => log.CorrelationId);
        });

        builder.Entity<StripeWebhookEvent>(entity =>
        {
            entity.HasKey(item => item.Id);
            entity.Property(item => item.EventId).HasMaxLength(255).IsRequired();
            entity.Property(item => item.StripeAccountId).HasMaxLength(255);
            entity.Property(item => item.EventType).HasMaxLength(120).IsRequired();
            entity.HasIndex(item => item.EventId).IsUnique();
            entity.HasIndex(item => new { item.StripeAccountId, item.ProviderCreatedAt });
        });

    }

    private void EnsureReportLogsAreAppendOnly()
    {
        var invalidEntry = ChangeTracker
            .Entries()
            .FirstOrDefault(entry =>
                entry.Entity is AuditLog or OrderEventLog or PaymentEventLog &&
                entry.State is EntityState.Modified or EntityState.Deleted);

        if (invalidEntry is not null)
        {
            throw new InvalidOperationException("Report log entries are immutable and cannot be updated or deleted.");
        }
    }
}
