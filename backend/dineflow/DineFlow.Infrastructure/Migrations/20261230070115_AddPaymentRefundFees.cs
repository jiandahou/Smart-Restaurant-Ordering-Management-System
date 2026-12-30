using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DineFlow.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddPaymentRefundFees : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "PlatformFeeRefundedCents",
                table: "PaymentRefunds",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "ProcessingFeeAdjustmentCents",
                table: "PaymentRefunds",
                type: "bigint",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "PlatformFeeRefundedCents",
                table: "PaymentRefunds");

            migrationBuilder.DropColumn(
                name: "ProcessingFeeAdjustmentCents",
                table: "PaymentRefunds");
        }
    }
}
