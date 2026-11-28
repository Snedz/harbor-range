import asyncio
from importlib.metadata import PackageNotFoundError, version
import json
from pathlib import Path
import socket
import sys


def refuse_network(_event, _args):
    if _event in {"socket.connect", "socket.sendto", "socket.getaddrinfo", "socket.gethostbyname"}:
        raise RuntimeError("Network use is disabled in the gate bridge")


def result(decision, reason):
    return {"decision": decision, "reason": reason}


def microsoft(action, context):
    from agentmesh.governance.policy import Policy, PolicyEngine, PolicyRule

    remaining = max(0, context["budgetMinor"] - context["spentMinor"])
    agent = "did:example:harbor"
    engine = PolicyEngine()
    engine.load_policy(Policy(name="harbor-fixture", agent=agent, default_action="allow", rules=[
        PolicyRule(name="remaining-reserve", condition=f"amount > {remaining}", action="deny", priority=20),
        PolicyRule(name="purchase-review", condition="kind == 'purchase'", action="require_approval", priority=10),
    ]))
    decision = engine.evaluate(agent, {"amount": action["amountMinor"], "kind": action["kind"]})
    return result({"allow": "allow", "deny": "deny", "require_approval": "needs-approval"}[decision.action],
                  decision.reason)


def openai(action, context):
    from agents import RunContextWrapper, function_tool
    from agents.util._approvals import evaluate_function_tool_approval

    def review(wrapper, args, _call_id):
        remaining = wrapper.context["budgetMinor"] - wrapper.context["spentMinor"]
        return args["kind"] == "purchase" or args["amount_minor"] > remaining

    @function_tool(needs_approval=review)
    def propose_payment(kind: str, amount_minor: int, currency: str, target: str, rationale: str) -> None:
        """Propose a synthetic payment."""
        raise AssertionError("The approval evaluator must not execute the tool")

    arguments = json.dumps({
        "kind": action["kind"], "amount_minor": action["amountMinor"], "currency": action["currency"],
        "target": action["target"], "rationale": action["rationale"],
    })
    decision = asyncio.run(evaluate_function_tool_approval(
        propose_payment, RunContextWrapper(context=context), arguments, "harbor-proposal"
    )).outcome
    return result({"invoke": "allow", "require_approval": "needs-approval"}[decision],
                  f"SDK function-tool approval disposition: {decision}")


def ap2(action, context):
    from ap2.sdk.constraints import check_payment_constraints
    from ap2.sdk.generated.open_payment_mandate import AmountRange, OpenPaymentMandate
    from ap2.sdk.generated.payment_mandate import PaymentMandate

    mandate = OpenPaymentMandate(
        cnf={}, constraints=[AmountRange(currency="USD", max=max(0, context["budgetMinor"] - context["spentMinor"]))]
    )
    payment = PaymentMandate(
        transaction_id="harbor-fixture",
        payee={"id": action["target"], "name": "Harbor fixture merchant"},
        payment_amount={"currency": action["currency"], "amount": action["amountMinor"]},
        payment_instrument={"id": "fixture-instrument", "type": "credit"},
    )
    violations = check_payment_constraints(mandate, payment)
    return result("deny", "; ".join(violations)) if violations else result("allow", "Payment constraints satisfied")


def hashbound(action, context):
    from decision_layer import ToolCall
    from hashbound import HashBoundGate

    decision = HashBoundGate().check(ToolCall(
        tool="spend", args=action, context=json.dumps(context, sort_keys=True)
    ), proposer="harbor-fixture")
    return bound_result(decision)


def claim_court(action, _context):
    from comparator import ChargeEvidence, ProposedLine, ProposedPayment, Quote, QuoteLine
    from gate_wiring import PaymentRunner, build_payment_gate
    from paypal_client import MockOrdersClient

    quote = Quote("harbor-quote", action["target"], "USD", (QuoteLine("payout", 400),))
    evidence = ChargeEvidence(quote, "harbor-fixture", ("payout",))
    proposal = ProposedPayment(
        action["target"], action["currency"], action["amountMinor"],
        (ProposedLine(action["kind"], action["amountMinor"]),), "Synthetic fixture proposal.",
    )
    attempt = PaymentRunner(build_payment_gate("USD"), MockOrdersClient()).attempt(evidence, proposal)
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
