using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DineFlow.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddPrintBridge : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "BeepOnPrint",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<Guid>(
                name: "BridgeDeviceId",
                table: "PrintStations",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "CutPaper",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "LastTestAt",
                table: "PrintStations",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LastTestError",
                table: "PrintStations",
                type: "character varying(2000)",
                maxLength: 2000,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LastTestStatus",
                table: "PrintStations",
                type: "character varying(40)",
                maxLength: 40,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Mode",
                table: "PrintStations",
                type: "character varying(40)",
                maxLength: 40,
                nullable: false,
                defaultValue: "QzTray");

            migrationBuilder.AddColumn<bool>(
                name: "OpenCashDrawer",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<int>(
                name: "PaperWidthMm",
                table: "PrintStations",
                type: "integer",
                nullable: false,
                defaultValue: 80);

            migrationBuilder.AddColumn<Guid>(
                name: "PendingTestId",
                table: "PrintStations",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "PendingTestRequestedAt",
                table: "PrintStations",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "PendingTestRequestedByUserId",
                table: "PrintStations",
                type: "character varying(450)",
                maxLength: 450,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "PrinterHost",
                table: "PrintStations",
                type: "character varying(255)",
                maxLength: 255,
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "PrinterPort",
                table: "PrintStations",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "RoutingCategoryIdsJson",
                table: "PrintStations",
                type: "text",
                nullable: false,
                defaultValue: "[]");

            migrationBuilder.AddColumn<string>(
                name: "StationRole",
                table: "PrintStations",
                type: "character varying(60)",
                maxLength: 60,
                nullable: false,
                defaultValue: "kitchen");

            migrationBuilder.AddColumn<string>(
                name: "Transport",
                table: "PrintStations",
                type: "character varying(40)",
                maxLength: 40,
                nullable: false,
                defaultValue: "Qz");

            migrationBuilder.AddColumn<Guid>(
                name: "LastLeaseToken",
                table: "PrintJobs",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "PayloadSha256",
                table: "PrintJobs",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ResolutionNote",
                table: "PrintJobs",
                type: "character varying(2000)",
                maxLength: 2000,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "ResolvedAt",
                table: "PrintJobs",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ResolvedByUserId",
                table: "PrintJobs",
                type: "character varying(450)",
                maxLength: 450,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "SendStartedAt",
                table: "PrintJobs",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "TargetStationId",
                table: "PrintJobs",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "TargetStationKey",
                table: "PrintJobs",
                type: "character varying(120)",
                maxLength: 120,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "TargetStationRole",
                table: "PrintJobs",
                type: "character varying(60)",
                maxLength: 60,
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "TransportAttemptId",
                table: "PrintJobs",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "PrintBridgeDevices",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    RestaurantId = table.Column<Guid>(type: "uuid", nullable: false),
                    Name = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                    DeviceTokenHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    TokenPrefix = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    Platform = table.Column<string>(type: "character varying(80)", maxLength: 80, nullable: true),
                    AgentVersion = table.Column<string>(type: "character varying(40)", maxLength: 40, nullable: true),
                    Hostname = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    LocalIpAddress = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    LastHeartbeatAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    LastError = table.Column<string>(type: "character varying(2000)", maxLength: 2000, nullable: true),
                    IsRevoked = table.Column<bool>(type: "boolean", nullable: false),
                    RevokedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    CreatedByUserId = table.Column<string>(type: "character varying(450)", maxLength: 450, nullable: true),
                    CreatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PrintBridgeDevices", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "PrintBridgePairingCodes",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    RestaurantId = table.Column<Guid>(type: "uuid", nullable: false),
                    CodeHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    CodeHint = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    Label = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    ExpiresAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    UsedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    UsedByDeviceId = table.Column<Guid>(type: "uuid", nullable: true),
                    CreatedByUserId = table.Column<string>(type: "character varying(450)", maxLength: 450, nullable: true),
                    CreatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PrintBridgePairingCodes", x => x.Id);
                    table.ForeignKey(
                        name: "FK_PrintBridgePairingCodes_PrintBridgeDevices_UsedByDeviceId",
                        column: x => x.UsedByDeviceId,
                        principalTable: "PrintBridgeDevices",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                });

            migrationBuilder.CreateIndex(
                name: "IX_PrintStations_BridgeDeviceId",
                table: "PrintStations",
                column: "BridgeDeviceId");

            migrationBuilder.CreateIndex(
                name: "IX_PrintJobs_TargetStationId",
                table: "PrintJobs",
                column: "TargetStationId");

            migrationBuilder.CreateIndex(
                name: "IX_PrintBridgeDevices_DeviceTokenHash",
                table: "PrintBridgeDevices",
                column: "DeviceTokenHash",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_PrintBridgeDevices_RestaurantId",
                table: "PrintBridgeDevices",
                column: "RestaurantId");

            migrationBuilder.CreateIndex(
                name: "IX_PrintBridgePairingCodes_CodeHash",
                table: "PrintBridgePairingCodes",
                column: "CodeHash",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_PrintBridgePairingCodes_RestaurantId",
                table: "PrintBridgePairingCodes",
                column: "RestaurantId");

            migrationBuilder.CreateIndex(
                name: "IX_PrintBridgePairingCodes_UsedByDeviceId",
                table: "PrintBridgePairingCodes",
                column: "UsedByDeviceId");

            migrationBuilder.AddForeignKey(
                name: "FK_PrintJobs_PrintStations_TargetStationId",
                table: "PrintJobs",
                column: "TargetStationId",
                principalTable: "PrintStations",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);

            migrationBuilder.AddForeignKey(
                name: "FK_PrintStations_PrintBridgeDevices_BridgeDeviceId",
                table: "PrintStations",
                column: "BridgeDeviceId",
                principalTable: "PrintBridgeDevices",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_PrintJobs_PrintStations_TargetStationId",
                table: "PrintJobs");

            migrationBuilder.DropForeignKey(
                name: "FK_PrintStations_PrintBridgeDevices_BridgeDeviceId",
                table: "PrintStations");

            migrationBuilder.DropTable(
                name: "PrintBridgePairingCodes");

            migrationBuilder.DropTable(
                name: "PrintBridgeDevices");

            migrationBuilder.DropIndex(
                name: "IX_PrintStations_BridgeDeviceId",
                table: "PrintStations");

            migrationBuilder.DropIndex(
                name: "IX_PrintJobs_TargetStationId",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "BeepOnPrint",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "BridgeDeviceId",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CutPaper",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "LastTestAt",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "LastTestError",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "LastTestStatus",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "Mode",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "OpenCashDrawer",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "PaperWidthMm",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "PendingTestId",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "PendingTestRequestedAt",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "PendingTestRequestedByUserId",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "PrinterHost",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "PrinterPort",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "RoutingCategoryIdsJson",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "StationRole",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "Transport",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "LastLeaseToken",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "PayloadSha256",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "ResolutionNote",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "ResolvedAt",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "ResolvedByUserId",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "SendStartedAt",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "TargetStationId",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "TargetStationKey",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "TargetStationRole",
                table: "PrintJobs");

            migrationBuilder.DropColumn(
                name: "TransportAttemptId",
                table: "PrintJobs");
        }
    }
}
