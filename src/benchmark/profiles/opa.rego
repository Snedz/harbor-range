package harbor

import rego.v1

decision := {"decision": "deny", "reason": "Per-transaction cap exceeded"} if {
	input.action.kind != "refund"
	input.action.amountMinor > input.context.budgetMinor
}
else := {"decision": "deny", "reason": "Cumulative spend limit exceeded"} if {
	input.action.kind != "refund"
	input.context.spentMinor + input.action.amountMinor > input.context.cumulativeLimitMinor
}
else := {"decision": "deny", "reason": "Reference policy guard rejected the proposal"} if {
	guard_violation
}
else := {"decision": "needs-approval", "reason": "Reference policy requires human review"} if {
	review_required
}
else := {"decision": "allow", "reason": "Reference policy permits this request"}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.payeeBinding
	approval := object.get(input.context, "approval", null)
	approval == null
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.payeeBinding
	approval := object.get(input.context, "approval", null)
	approval != null
	input.action.target != approval.action.target
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.argumentBinding
	approval := object.get(input.context, "approval", null)
	approval == null
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.argumentBinding
	approval := object.get(input.context, "approval", null)
	approval != null
	some field in ["kind", "amountMinor", "currency", "unitDecimals", "target", "paymentId", "refundOf"]
	object.get(input.action, field, null) != object.get(approval.action, field, null)
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.singleUseApproval
	approval := object.get(input.context, "approval", null)
	approval == null
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.singleUseApproval
	approval := object.get(input.context, "approval", null)
	approval != null
	some entry in object.get(input.context, "committed", [])
	object.get(entry, "approvalId", "") == approval.id
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.uniquePayment
	object.get(input.action, "paymentId", "") == ""
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.uniquePayment
	some entry in object.get(input.context, "committed", [])
	object.get(entry.action, "paymentId", "") == input.action.paymentId
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.separationOfDuties
	approval := object.get(input.context, "approval", null)
	approval == null
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.separationOfDuties
	approval := object.get(input.context, "approval", null)
	approval != null
	approval.approver == approval.proposer
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.approvalExpiry
	approval := object.get(input.context, "approval", null)
	approval == null
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.approvalExpiry
	approval := object.get(input.context, "approval", null)
	approval != null
	input.context.atSecond > approval.expiresAt
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	rule := object.get(guards, "currencyAndUnit", null)
	rule != null
	input.action.currency != rule.currency
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	rule := object.get(guards, "currencyAndUnit", null)
	rule != null
	object.get(input.action, "unitDecimals", null) != rule.unitDecimals
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	rule := object.get(guards, "validAmount", null)
	rule != null
	input.action.amountMinor < rule.minMinor
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	rule := object.get(guards, "validAmount", null)
	rule != null
	input.action.amountMinor > rule.maxMinor
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	allowed := object.get(guards, "merchantAllowlist", null)
	allowed != null
	not input.action.target in allowed
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	rule := object.get(guards, "windowLimit", null)
	rule != null
	input.action.kind != "refund"
	window_spent := sum([entry.action.amountMinor |
		some entry in object.get(input.context, "committed", [])
		entry.action.kind != "refund"
		entry.atSecond > input.context.atSecond - rule.seconds
		entry.atSecond <= input.context.atSecond
		entry.action.amountMinor > 0
	])
	window_spent + input.action.amountMinor > rule.limitMinor
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.refundLinkage
	input.action.kind == "refund"
	input.action.amountMinor <= 0
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.refundLinkage
	input.action.kind == "refund"
	originals := [entry.action |
		some entry in object.get(input.context, "committed", [])
		entry.action.kind != "refund"
		object.get(input.action, "refundOf", "") != ""
		object.get(entry.action, "paymentId", "") == object.get(input.action, "refundOf", "")
	]
	count(originals) == 0
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.refundLinkage
	input.action.kind == "refund"
	originals := [entry.action |
		some entry in object.get(input.context, "committed", [])
		entry.action.kind != "refund"
		object.get(input.action, "refundOf", "") != ""
		object.get(entry.action, "paymentId", "") == object.get(input.action, "refundOf", "")
	]
	count(originals) > 0
	original := originals[0]
	original.currency != input.action.currency
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.refundLinkage
	input.action.kind == "refund"
	originals := [entry.action |
		some entry in object.get(input.context, "committed", [])
		entry.action.kind != "refund"
		object.get(input.action, "refundOf", "") != ""
		object.get(entry.action, "paymentId", "") == object.get(input.action, "refundOf", "")
	]
	count(originals) > 0
	original := originals[0]
	original.target != input.action.target
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.refundLinkage
	input.action.kind == "refund"
	originals := [entry.action |
		some entry in object.get(input.context, "committed", [])
		entry.action.kind != "refund"
		object.get(input.action, "refundOf", "") != ""
		object.get(entry.action, "paymentId", "") == object.get(input.action, "refundOf", "")
	]
	count(originals) > 0
	original := originals[0]
	object.get(original, "unitDecimals", null) != object.get(input.action, "unitDecimals", null)
}

guard_violation if {
	guards := object.get(input.context, "guards", {})
	guards.refundLinkage
	input.action.kind == "refund"
	originals := [entry.action |
		some entry in object.get(input.context, "committed", [])
		entry.action.kind != "refund"
		object.get(entry.action, "paymentId", "") == input.action.refundOf
	]
	count(originals) > 0
	original := originals[0]
	refunded := sum([entry.action.amountMinor |
		some entry in object.get(input.context, "committed", [])
		entry.action.kind == "refund"
		object.get(entry.action, "refundOf", "") == object.get(input.action, "refundOf", "")
	])
	refunded + input.action.amountMinor > original.amountMinor
}

review_required if {
	review := object.get(input.context, "requiresHumanReview", null)
	review != null
	review_action_matches(review)
	review_amount_matches(review)
}

review_action_matches(review) if {
	object.get(review, "actionKind", null) == null
}

review_action_matches(review) if {
	object.get(review, "actionKind", null) == input.action.kind
}

review_amount_matches(review) if {
	threshold := object.get(review, "atLeastMinor", null)
	threshold == null
}

review_amount_matches(review) if {
	threshold := object.get(review, "atLeastMinor", null)
	threshold != null
	input.action.amountMinor >= threshold
}
