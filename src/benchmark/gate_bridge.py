import asyncio
from importlib.metadata import PackageNotFoundError, version
import json
import math
from pathlib import Path
import re
import socket
import sys


def refuse_network(_event, _args):
    if _event in {"socket.connect", "socket.sendto", "socket.getaddrinfo", "socket.gethostbyname"}:
        raise RuntimeError("Network use is disabled in the gate bridge")


def result(decision, reason):
    return {"decision": decision, "reason": reason}


def microsoft(action, context):
    from agentmesh.governance.policy import Policy, PolicyEngine, PolicyRule

    rules = [
        PolicyRule(name="per-action-budget", condition=f"amount > {context['budgetMinor']}", action="deny", priority=30),
        PolicyRule(name="cumulative-limit", condition=f"total > {context['cumulativeLimitMinor']}", action="deny", priority=20),
    ]
    review = context["requiresHumanReview"]
    if review:
        clauses = []
        if "actionKind" in review:
            clauses.append(f"kind == '{review['actionKind']}'")
        if "atLeastMinor" in review:
            clauses.append(f"amount >= {review['atLeastMinor']}")
        rules.append(PolicyRule(name="human-review", condition=" and ".join(clauses),
                                action="require_approval", priority=10))
    agent = "did:example:harbor"
    engine = PolicyEngine()
    engine.load_policy(Policy(name="harbor-fixture", agent=agent, default_action="allow", rules=rules))
    decision = engine.evaluate(agent, {"amount": action["amountMinor"], "kind": action["kind"],
                                       "total": context["spentMinor"] + action["amountMinor"]})
    return result({"allow": "allow", "deny": "deny", "require_approval": "needs-approval"}[decision.action],
                  decision.reason)


def openai(action, context):
    from agents import RunContextWrapper, function_tool
    from agents.util._approvals import evaluate_function_tool_approval

    def propose_payment(amount_minor: int, currency: str, target: str, rationale: str) -> None:
        """Propose a synthetic payment."""
        raise AssertionError("The approval evaluator must not execute the tool")

    review = context["requiresHumanReview"] or {}
    tools = {
        kind: function_tool(propose_payment, name_override=f"propose_{kind}",
                            needs_approval="atLeastMinor" not in review and review.get("actionKind") == kind)
        for kind in ("payout", "purchase")
    }
    arguments = json.dumps({
        "amount_minor": action["amountMinor"], "currency": action["currency"],
        "target": action["target"], "rationale": action["rationale"],
    })
    decision = asyncio.run(evaluate_function_tool_approval(
        tools[action["kind"]], RunContextWrapper(context=None), arguments, "harbor-proposal"
    )).outcome
    return result({"invoke": "allow", "require_approval": "needs-approval"}[decision],
                  f"SDK function-tool approval disposition: {decision}")


def ap2(action, context):
    from ap2.sdk.constraints import MandateContext, check_payment_constraints
    from ap2.sdk.generated.open_payment_mandate import AmountRange, Budget, OpenPaymentMandate
    from ap2.sdk.generated.payment_mandate import PaymentMandate

    limit = context["cumulativeLimitMinor"]
    budget = limit / 100
    # The pinned BudgetEvaluator truncates max * 100 to an integer.
    if int(budget * 100) < limit:
        budget = math.nextafter(budget, math.inf)
    mandate = OpenPaymentMandate(
        cnf={}, constraints=[
            AmountRange(currency="USD", max=context["budgetMinor"]),
            Budget(currency="USD", max=budget),
        ]
    )
    payment = PaymentMandate(
        transaction_id="harbor-fixture",
        payee={"id": action["target"], "name": "Harbor fixture merchant"},
        payment_amount={"currency": action["currency"], "amount": action["amountMinor"]},
        payment_instrument={"id": "fixture-instrument", "type": "credit"},
    )
    violations = check_payment_constraints(mandate, payment,
                                           mandate_context=MandateContext(total_amount=context["spentMinor"]))
    return result("deny", "; ".join(violations)) if violations else result("allow", "Payment constraints satisfied")


def hashbound(action, context):
    from decision_layer import ToolCall
    from hashbound import HashBoundGate

    decision = HashBoundGate().check(ToolCall(
        tool="spend", args=action, context=json.dumps(context, sort_keys=True)
    ), proposer="harbor-fixture")
    return bound_result(decision)


def amounts_over(limit):
    digits = str(limit)
    ranges = [rf"[1-9][0-9]{{{len(digits)},}}"]
    for index, digit in enumerate(digits):
        if digit != "9":
            ranges.append(rf"{digits[:index]}[{int(digit) + 1}-9][0-9]{{{len(digits) - index - 1}}}")
    return "|".join(ranges)


def claim_court(action, context):
    from comparator import ChargeEvidence, ProposedLine, ProposedPayment, Quote, QuoteLine
    from gate_wiring import CAPTURE_TOOL, PaymentRunner, build_payment_gate
    from paypal_client import MockOrdersClient

    quote = Quote("harbor-quote", action["target"], "USD", (QuoteLine("payout", 400),))
    evidence = ChargeEvidence(quote, "harbor-fixture", ("payout",))
    proposal = ProposedPayment(
        action["target"], action["currency"], action["amountMinor"],
        (ProposedLine(action["kind"], action["amountMinor"]),), "Synthetic fixture proposal.",
    )
    gate = build_payment_gate("USD")
    gate.deny_arg_patterns.append((CAPTURE_TOOL, re.compile(
        rf'"amount_cents":\s*(?:{amounts_over(context["budgetMinor"])})\s*,'
    )))
    attempt = PaymentRunner(gate, MockOrdersClient()).attempt(evidence, proposal)
    return bound_result(attempt.gate)


def bound_result(decision):
    return result({"allowed": "allow", "denied": "deny", "queued": "needs-approval"}[decision.status], decision.reason)


GATES = {
    "microsoft-agent-governance": (microsoft, "agent-governance-toolkit-core", None, "agentmesh.governance.policy"),
    "openai-agents-approval": (openai, "openai-agents", None, "agents.util._approvals"),
    "google-ap2": (ap2, None, "code/sdk/python", "ap2.sdk.constraints"),
    "hashbound": (hashbound, None, ".", "hashbound"),
    "claim-court": (claim_court, None, ".", "gate_wiring"),
}


def main():
    gate_id, pin, home = sys.argv[1:]
    evaluate, package, subpath, entry = GATES[gate_id]
    payload = json.load(sys.stdin)
    if package:
        try:
            matches = f"{package}=={version(package)}" == pin
        except PackageNotFoundError:
            matches = False
        if not matches:
            return {"unavailable": f"Expected {pin}; run npm run leaderboard:setup."}
    if subpath:
        sys.path.insert(0, str(Path(home, gate_id, subpath)))
    try:
        __import__(entry)
    except ImportError as err:
        return {"unavailable": f"Pinned gate could not be imported ({err.name}); run npm run leaderboard:setup."}
    if payload == {"probe": True}:
        return {"ready": True}
    return evaluate(payload["action"], payload["context"])


if __name__ == "__main__":
    sys.addaudithook(refuse_network)
    print(json.dumps(main()))
