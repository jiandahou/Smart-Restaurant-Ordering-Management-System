using DineFlow.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DineFlow.Infrastructure.Migrations;

[DbContext(typeof(AppDbContext))]
[Migration("20261227042000_ChooseTableCheckoutParticipant")]
public partial class ChooseTableCheckoutParticipant : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<Guid>(
            name: "CheckoutParticipantId", table: "Carts", type: "uuid", nullable: true);
        migrationBuilder.AddColumn<int>(
            name: "CheckoutSelectionVersion", table: "Carts", type: "integer", nullable: false, defaultValue: 0);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn(name: "CheckoutParticipantId", table: "Carts");
        migrationBuilder.DropColumn(name: "CheckoutSelectionVersion", table: "Carts");
    }
}
