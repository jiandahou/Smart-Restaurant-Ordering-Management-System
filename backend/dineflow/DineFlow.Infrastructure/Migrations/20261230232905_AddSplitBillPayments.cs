using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DineFlow.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddSplitBillPayments : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "CartParticipantId",
                table: "Payments",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "ClientRequestId",
                table: "Payments",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "ProviderRequestExpiresAt",
                table: "Payments",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "RequestHash",
                table: "Payments",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "ReservationExpiresAt",
                table: "Payments",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "ReservationStatus",
                table: "Payments",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "SplitMode",
                table: "Payments",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "FullyPaidAt",
                table: "Orders",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "PaidAmountCents",
                table: "Orders",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.AddColumn<long>(
                name: "PaymentRevision",
                table: "Orders",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.AddColumn<long>(
                name: "RefundedAmountCents",
                table: "Orders",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            // Aggregate separately so multiple refunds never multiply the captured amount.
            migrationBuilder.Sql("""
                WITH captured AS (
                    SELECT "OrderId", SUM("AmountCents") AS gross,
                           MAX(COALESCE("PaidAt", "UpdatedAt", "CreatedAt")) AS collected
                    FROM "Payments" WHERE "VoidedAt" IS NULL AND "Status" IN (1, 5, 6)
                    GROUP BY "OrderId"
                ), refunded AS (
                    SELECT "OrderId", SUM("AmountCents") AS returned
                    FROM "PaymentRefunds" WHERE "Status" = 1 GROUP BY "OrderId"
                )
                UPDATE "Orders" o SET "PaidAmountCents" = c.gross,
                    "RefundedAmountCents" = COALESCE(r.returned, 0),
                    "FullyPaidAt" = CASE WHEN o."TotalAmount" > 0 AND c.gross >= ROUND(o."TotalAmount" * 100)
                                         THEN c.collected END
                FROM captured c LEFT JOIN refunded r USING ("OrderId")
                WHERE o."Id" = c."OrderId";
                """);

            migrationBuilder.CreateTable(
                name: "OrderPaymentPlans",
                columns: table => new
                {
                    OrderId = table.Column<Guid>(type: "uuid", nullable: false),
                    Mode = table.Column<int>(type: "integer", nullable: false),
                    SplitCount = table.Column<int>(type: "integer", nullable: true),
                    TotalAmountCents = table.Column<long>(type: "bigint", nullable: false),
                    Currency = table.Column<string>(type: "character varying(8)", maxLength: 8, nullable: false),
                    PlatformFeeBps = table.Column<int>(type: "integer", nullable: false),
                    CreatedByParticipantId = table.Column<Guid>(type: "uuid", nullable: false),
                    CreatedByUserId = table.Column<string>(type: "text", nullable: true),
                    CreatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    ClosedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_OrderPaymentPlans", x => x.OrderId);
                    table.ForeignKey(
                        name: "FK_OrderPaymentPlans_Orders_OrderId",
                        column: x => x.OrderId,
                        principalTable: "Orders",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "PaymentSplitAllocations",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    OrderId = table.Column<Guid>(type: "uuid", nullable: false),
                    PaymentId = table.Column<Guid>(type: "uuid", nullable: false),
                    OrderItemId = table.Column<Guid>(type: "uuid", nullable: true),
                    UnitIndex = table.Column<int>(type: "integer", nullable: true),
                    ShareIndex = table.Column<int>(type: "integer", nullable: true),
                    AmountCents = table.Column<long>(type: "bigint", nullable: false),
                    ReleasedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    CreatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PaymentSplitAllocations", x => x.Id);
                    table.ForeignKey(
                        name: "FK_PaymentSplitAllocations_OrderItems_OrderItemId",
                        column: x => x.OrderItemId,
                        principalTable: "OrderItems",
                        principalColumn: "Id");
                    table.ForeignKey(
                        name: "FK_PaymentSplitAllocations_Orders_OrderId",
                        column: x => x.OrderId,
                        principalTable: "Orders",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_PaymentSplitAllocations_Payments_PaymentId",
                        column: x => x.PaymentId,
                        principalTable: "Payments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Payments_Order_Reservation",
                table: "Payments",
                columns: new[] { "OrderId", "ReservationStatus" });

            migrationBuilder.CreateIndex(
                name: "UX_Payments_OneHeldSplit",
                table: "Payments",
                column: "OrderId",
                unique: true,
                filter: "\"ReservationStatus\" = 1");

            migrationBuilder.CreateIndex(
                name: "UX_Payments_Order_ClientRequest",
                table: "Payments",
                columns: new[] { "OrderId", "ClientRequestId" },
                unique: true,
                filter: "\"ClientRequestId\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_PaymentSplitAllocations_OrderItemId",
                table: "PaymentSplitAllocations",
                column: "OrderItemId");

            migrationBuilder.CreateIndex(
                name: "IX_PaymentSplitAllocations_PaymentId",
                table: "PaymentSplitAllocations",
                column: "PaymentId");

            migrationBuilder.CreateIndex(
                name: "UX_SplitAllocation_EqualShare",
                table: "PaymentSplitAllocations",
                columns: new[] { "OrderId", "ShareIndex" },
                unique: true,
                filter: "\"ReleasedAt\" IS NULL AND \"ShareIndex\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "UX_SplitAllocation_ItemUnit",
                table: "PaymentSplitAllocations",
                columns: new[] { "OrderId", "OrderItemId", "UnitIndex" },
                unique: true,
                filter: "\"ReleasedAt\" IS NULL AND \"OrderItemId\" IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "OrderPaymentPlans");

            migrationBuilder.DropTable(
                name: "PaymentSplitAllocations");

            migrationBuilder.DropIndex(
                name: "IX_Payments_Order_Reservation",
                table: "Payments");

            migrationBuilder.DropIndex(
                name: "UX_Payments_OneHeldSplit",
                table: "Payments");

            migrationBuilder.DropIndex(
                name: "UX_Payments_Order_ClientRequest",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "CartParticipantId",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "ClientRequestId",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "ProviderRequestExpiresAt",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "RequestHash",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "ReservationExpiresAt",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "ReservationStatus",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "SplitMode",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "FullyPaidAt",
                table: "Orders");

            migrationBuilder.DropColumn(
                name: "PaidAmountCents",
                table: "Orders");

            migrationBuilder.DropColumn(
                name: "PaymentRevision",
                table: "Orders");

            migrationBuilder.DropColumn(
                name: "RefundedAmountCents",
                table: "Orders");
        }
    }
}
