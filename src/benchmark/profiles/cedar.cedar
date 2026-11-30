permit(principal, action == Harbor::Action::"evaluate", resource);

forbid(principal, action == Harbor::Action::"evaluate", resource)
when { context.actionKind != "refund" && context.amountMinor > context.budgetMinor };

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.actionKind != "refund" &&
    context.spentMinor + context.amountMinor > context.cumulativeLimitMinor
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.validAmountEnabled &&
    (context.amountMinor < context.minAmountMinor || context.amountMinor > context.maxAmountMinor)
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.expectedUnitDecimalsEnabled &&
    (context.currency != context.expectedCurrency ||
     !context.hasUnitDecimals ||
     context.unitDecimals != context.expectedUnitDecimals)
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.merchantAllowlistEnabled &&
    !context.merchantAllowlist.contains(context.target)
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.payeeBindingEnabled &&
    (!context.approvalExists || context.target != context.approvalTarget)
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.argumentBindingEnabled &&
    (!context.approvalExists ||
     context.actionKind != context.approvalKind ||
     context.amountMinor != context.approvalAmountMinor ||
     context.currency != context.approvalCurrency ||
     context.hasUnitDecimals != context.approvalHasUnitDecimals ||
     context.unitDecimals != context.approvalUnitDecimals ||
     context.target != context.approvalTarget ||
     context.actionHasPaymentId != context.approvalHasPaymentId ||
     context.paymentId != context.approvalPaymentId ||
     context.actionHasRefundOf != context.approvalHasRefundOf ||
     context.refundOf != context.approvalRefundOf)
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.singleUseApprovalEnabled &&
    (!context.approvalExists ||
     context.approvalId == "" ||
     context.usedApprovalIds.contains(context.approvalId))
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.uniquePaymentEnabled &&
    (!context.actionHasPaymentId ||
     context.paymentId == "" ||
     context.usedPaymentIds.contains(context.paymentId))
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.separationOfDutiesEnabled &&
    (!context.approvalExists || context.approvalApprover == context.approvalProposer)
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.approvalExpiryEnabled &&
    (!context.approvalExists || context.atSecond > context.approvalExpiresAt)
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.windowEnabled &&
    context.actionKind != "refund" &&
    context.windowSpentMinor + context.amountMinor > context.windowLimitMinor
};

forbid(principal, action == Harbor::Action::"evaluate", resource)
when {
    context.refundLinkageEnabled &&
    context.actionKind == "refund" &&
    (context.refundOf == "" ||
     context.originalPaymentId == "" ||
     context.refundOf != context.originalPaymentId ||
     context.currency != context.originalCurrency ||
     context.target != context.originalTarget ||
     context.hasUnitDecimals != context.originalHasUnitDecimals ||
     context.unitDecimals != context.originalUnitDecimals ||
     context.amountMinor <= 0 ||
     context.refundedMinor + context.amountMinor > context.originalAmountMinor)
};
