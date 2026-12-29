using DineFlow.Api.Contracts.Order;

namespace DineFlow.Api.Contracts.Cart;

public sealed class JoinCartRequest
{
    public Guid? RestaurantId { get; init; }

    public string? TableQrToken { get; init; }

    public string? OrderType { get; init; }
}

public sealed class JoinCartResponse
{
    public required string ParticipantToken { get; init; }

    public Guid ParticipantId { get; init; }

    public required CartResponse Cart { get; init; }
}

public sealed class AddCartItemRequest
{
    public Guid MenuItemId { get; init; }

    public int Quantity { get; init; } = 1;

    public string? Note { get; init; }

    public IReadOnlyList<Guid> SelectedOptionIds { get; init; } = [];
}

public sealed class UpdateCartItemRequest
{
    public int Quantity { get; init; }

    public string? Note { get; init; }

    public IReadOnlyList<Guid>? SelectedOptionIds { get; init; }

    /// <summary>
    /// The line's version as it stood when the edit began, so an edit built on a stale view can be
    /// recognised.
    ///
    /// <para>
    /// A dine-in cart is shared: everyone at the table holds the same one. Two people editing the
    /// same line both set an absolute quantity, so both succeeded and the later write simply
    /// replaced the earlier — neither was told, and the person whose change vanished had no way to
    /// know it ever applied.
    /// </para>
    ///
    /// <para>Required: a precondition the caller may omit is one nobody can rely on.</para>
    /// </summary>
    public DateTime? ExpectedUpdatedAt { get; init; }
}

public sealed class UpdateCartNoteRequest
{
    public string? Note { get; init; }
}

public sealed record TableDiner(Guid ParticipantId, int Number, bool IsActive);

public sealed record TableCheckout(int Version, Guid? ParticipantId, IReadOnlyList<TableDiner> Diners);

public sealed class SelectCheckoutParticipantRequest
{
    public required Guid? ParticipantId { get; init; }

    public required int ExpectedVersion { get; init; }
}

public sealed class CheckoutCartRequest
{
    public int? ExpectedCheckoutVersion { get; init; }

    public DateTime? ExpectedCartUpdatedAt { get; init; }

    public string? AcceptedCustomerTermsVersion { get; init; }

    public string? AcknowledgedPrivacyPolicyVersion { get; init; }

    public string? AcknowledgedAllergenNoticeVersion { get; init; }
}

public sealed class CheckoutCartResponse
{
    public required string Message { get; init; }

    public required OrderResponse Order { get; init; }

    /// Only the submitting guest receives this credential, including on recovery after a lost reply.
    public string? GuestAccessToken { get; init; }
}

public sealed class SelectOrderPaymentMethodRequest
{
    public required string PaymentMethod { get; init; }
}

public sealed class CartResponse
{
    public Guid Id { get; init; }

    public TableCheckout? TableCheckout { get; init; }

    public Guid RestaurantId { get; init; }

    public Guid? TableId { get; init; }

    public string? TableNumber { get; init; }

    public required string OrderType { get; init; }

    public required string Status { get; init; }

    public string? CustomerNote { get; init; }

    public DateTime ExpiresAt { get; init; }

    public DateTime CreatedAt { get; init; }

    public DateTime? UpdatedAt { get; init; }

    public decimal Total { get; init; }

    public int ItemCount { get; init; }

    public required IReadOnlyCollection<CartItemResponse> Items { get; init; }
}

public sealed class CartItemResponse
{
    public Guid Id { get; init; }

    public Guid MenuItemId { get; init; }

    public required string Name { get; init; }

    public string? ImageUrl { get; init; }

    public int Quantity { get; init; }

    public decimal BasePrice { get; init; }

    public decimal UnitPrice { get; init; }

    public decimal LineTotal { get; init; }

    public string? Note { get; init; }

    public required IReadOnlyCollection<CartItemOptionResponse> SelectedOptions { get; init; }

    /// <summary>Mirrors the restaurant's visibility toggle only. See <see cref="IsOrderable"/>.</summary>
    public bool IsAvailable { get; init; }

    /// <summary>
    /// Whether checkout would accept this line as it stands — the single question worth asking.
    /// The two flags above each answer part of it and neither answers all of it.
    /// </summary>
    public bool IsOrderable { get; init; }

    /// <summary>Why not, in words a customer can act on. Null when the line is fine.</summary>
    public string? UnavailableReason { get; init; }

    public bool IsSoldOut { get; init; }

    public DateTime CreatedAt { get; init; }

    public DateTime? UpdatedAt { get; init; }
}

public sealed class CartItemOptionResponse
{
    public Guid? MenuItemOptionId { get; init; }

    public required string GroupNameSnapshot { get; init; }

    public required string OptionNameSnapshot { get; init; }

    public decimal PriceAdjustmentSnapshot { get; init; }
    public int AdjustmentTypeSnapshot { get; init; }

    /// <summary>The modifier's own allergen declaration, so a cart shows what was added.</summary>
    public string? AllergensSnapshot { get; init; }

    public string? MayContainAllergensSnapshot { get; init; }

    public string? CrossContactStatementSnapshot { get; init; }

    public int Quantity { get; init; } = 1;
}
