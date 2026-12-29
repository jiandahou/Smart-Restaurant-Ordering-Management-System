using DineFlow.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DineFlow.Infrastructure.Migrations
{
    [DbContext(typeof(AppDbContext))]
    [Migration("20261227093249_AddRestaurantPaymentProviders")]
    public partial class AddRestaurantPaymentProviders : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "OnlinePaymentProvider",
                table: "Restaurants",
                type: "character varying(64)",
                maxLength: 64,
                nullable: false,
                defaultValue: "Stripe");

            migrationBuilder.AddColumn<string>(
                name: "SquareApplicationId",
                table: "Restaurants",
                type: "character varying(128)",
                maxLength: 128,
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "SquareChargesEnabled",
                table: "Restaurants",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<string>(
                name: "SquareLocationId",
                table: "Restaurants",
                type: "character varying(128)",
                maxLength: 128,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SquareLocationName",
                table: "Restaurants",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SquareMerchantId",
                table: "Restaurants",
                type: "character varying(128)",
                maxLength: 128,
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "SquareFeeAmountCents",
                table: "Payments",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SquareLocationId",
                table: "Payments",
                type: "character varying(128)",
                maxLength: 128,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SquareMerchantId",
                table: "Payments",
                type: "character varying(128)",
                maxLength: 128,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "SquareConnections",
                columns: table => new
                {
                    RestaurantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProtectedTokens = table.Column<string>(type: "text", nullable: true),
                    ExpiresAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    RefreshedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    State = table.Column<string>(type: "character varying(96)", maxLength: 96, nullable: true),
                    StartedByUserId = table.Column<string>(type: "character varying(450)", maxLength: 450, nullable: true),
                    StateExpiresAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SquareConnections", x => x.RestaurantId);
                    table.ForeignKey(
                        name: "FK_SquareConnections_Restaurants_RestaurantId",
                        column: x => x.RestaurantId,
                        principalTable: "Restaurants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "SquareWebhookEvents",
                columns: table => new
                {
                    EventId = table.Column<string>(type: "character varying(255)", maxLength: 255, nullable: false),
                    ProcessedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SquareWebhookEvents", x => x.EventId);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Restaurants_SquareMerchantId",
                table: "Restaurants",
                column: "SquareMerchantId");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Restaurants_OnlinePaymentProvider",
                table: "Restaurants",
                sql: "\"OnlinePaymentProvider\" IN ('Stripe', 'Square')");

            migrationBuilder.CreateIndex(
                name: "IX_Payments_Provider_ProviderPaymentIntentId",
                table: "Payments",
                columns: new[] { "Provider", "ProviderPaymentIntentId" },
                unique: true,
                filter: "\"Provider\" = 'Square' AND \"ProviderPaymentIntentId\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_SquareConnections_State",
                table: "SquareConnections",
                column: "State",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "SquareConnections");

            migrationBuilder.DropTable(
                name: "SquareWebhookEvents");

            migrationBuilder.DropIndex(
                name: "IX_Restaurants_SquareMerchantId",
                table: "Restaurants");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Restaurants_OnlinePaymentProvider",
                table: "Restaurants");

            migrationBuilder.DropIndex(
                name: "IX_Payments_Provider_ProviderPaymentIntentId",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "OnlinePaymentProvider",
                table: "Restaurants");

            migrationBuilder.DropColumn(
                name: "SquareApplicationId",
                table: "Restaurants");

            migrationBuilder.DropColumn(
                name: "SquareChargesEnabled",
                table: "Restaurants");

            migrationBuilder.DropColumn(
                name: "SquareLocationId",
                table: "Restaurants");

            migrationBuilder.DropColumn(
                name: "SquareLocationName",
                table: "Restaurants");

            migrationBuilder.DropColumn(
                name: "SquareMerchantId",
                table: "Restaurants");

            migrationBuilder.DropColumn(
                name: "SquareFeeAmountCents",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "SquareLocationId",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "SquareMerchantId",
                table: "Payments");
        }
    }
}
