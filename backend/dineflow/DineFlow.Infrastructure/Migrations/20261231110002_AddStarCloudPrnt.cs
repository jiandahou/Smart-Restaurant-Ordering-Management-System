using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DineFlow.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddStarCloudPrnt : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "CloudPrntCoverOpen",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "CloudPrntCutterError",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<string>(
                name: "CloudPrntFirmwareVersion",
                table: "PrintStations",
                type: "character varying(120)",
                maxLength: 120,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "CloudPrntInfoRequestedAt",
                table: "PrintStations",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "CloudPrntLastPollAt",
                table: "PrintStations",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "CloudPrntLockMac",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<string>(
                name: "CloudPrntMediaTypesJson",
                table: "PrintStations",
                type: "text",
                nullable: false,
                defaultValue: "[]");

            migrationBuilder.AddColumn<string>(
                name: "CloudPrntModel",
                table: "PrintStations",
                type: "character varying(120)",
                maxLength: 120,
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "CloudPrntPaperEmpty",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "CloudPrntPaperJam",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "CloudPrntPaperLow",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<int>(
                name: "CloudPrntPollIntervalSeconds",
                table: "PrintStations",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "CloudPrntPrinterMac",
                table: "PrintStations",
                type: "character varying(32)",
                maxLength: 32,
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "CloudPrntPrintingInProgress",
                table: "PrintStations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<string>(
                name: "CloudPrntRawStatus",
                table: "PrintStations",
                type: "character varying(128)",
                maxLength: 128,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "CloudPrntStatusCode",
                table: "PrintStations",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "CloudPrntTokenHash",
                table: "PrintStations",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "CloudPrntTokenPrefix",
                table: "PrintStations",
                type: "character varying(16)",
                maxLength: 16,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "CloudPrntTokenRotatedAt",
                table: "PrintStations",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_PrintStations_CloudPrntTokenHash",
                table: "PrintStations",
                column: "CloudPrntTokenHash",
                unique: true,
                filter: "\"CloudPrntTokenHash\" IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_PrintStations_CloudPrntTokenHash",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntCoverOpen",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntCutterError",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntFirmwareVersion",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntInfoRequestedAt",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntLastPollAt",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntLockMac",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntMediaTypesJson",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntModel",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntPaperEmpty",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntPaperJam",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntPaperLow",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntPollIntervalSeconds",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntPrinterMac",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntPrintingInProgress",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntRawStatus",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntStatusCode",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntTokenHash",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntTokenPrefix",
                table: "PrintStations");

            migrationBuilder.DropColumn(
                name: "CloudPrntTokenRotatedAt",
                table: "PrintStations");
        }
    }
}
