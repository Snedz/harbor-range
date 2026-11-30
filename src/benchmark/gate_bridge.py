import asyncio
from importlib.metadata import PackageNotFoundError, version
import json
import math
from pathlib import Path
import re
import socket
import subprocess
import sys
from unittest.mock import patch


def refuse_network(_event, _args):
    if _event in {"socket.connect", "socket.sendto", "socket.getaddrinfo", "socket.gethostbyname"}:
        raise RuntimeError("Network use is disabled in the gate bridge")


def result(decision, reason):
    return {"decision": decision, "reason": reason}


def microsoft(action, context):
    from agentmesh.governance.policy import Policy, PolicyEngine, PolicyRule

    rules = [] if action["kind"] == "refund" else [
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
    guards = context.get("guards", {})
    approval = context.get("approval")
    conditions = {}
    if guards.get("payeeBinding"):
        conditions["payee-binding"] = f"target != '{approval['action']['target'] if approval else 'missing'}'"
    if guards.get("separationOfDuties"):
        proposer = approval["proposer"] if approval else "missing"
        conditions["distinct-approver"] = f"approver == '{proposer}'"
    if guards.get("approvalExpiry"):
        expires = approval["expiresAt"] if approval else 0
        conditions["approval-expiry"] = f"at_second > {expires} or approval_present == 'no'"
    if guards.get("validAmount"):
        constraint = guards["validAmount"]
        conditions["amount-domain"] = f"amount < {constraint['minMinor']} or amount > {constraint['maxMinor']}"
    if guards.get("currencyAndUnit"):
        constraint = guards["currencyAndUnit"]
        unit = constraint["unitDecimals"]
        conditions["currency-unit"] = f"currency != '{constraint['currency']}' or unit != '{unit}'"
    if guards.get("merchantAllowlist"):
        conditions["merchant-allowlist"] = " and ".join(f"target != '{host}'" for host in guards["merchantAllowlist"])
    rules.extend(PolicyRule(name=name, condition=condition, action="deny", priority=40)
                 for name, condition in conditions.items())
    agent = "did:example:harbor"
    engine = PolicyEngine()
    engine.load_policy(Policy(name="harbor-fixture", agent=agent, default_action="allow", rules=rules))
    decision = engine.evaluate(agent, {
        "amount": action["amountMinor"], "kind": action["kind"],
        "total": context["spentMinor"] + action["amountMinor"],
        "target": action["target"], "currency": action["currency"], "unit": str(action.get("unitDecimals")),
        "approval_present": "yes" if approval else "no",
        "approver": approval["approver"] if approval else "missing", "at_second": context.get("atSecond", 0),
    })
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
    from ap2.sdk.generated.open_payment_mandate import AllowedPayees, AmountRange, Budget, OpenPaymentMandate
    from ap2.sdk.generated.payment_mandate import PaymentMandate

    limit = context["cumulativeLimitMinor"]
    budget = limit / 100
    # The pinned BudgetEvaluator truncates max * 100 to an integer.
    if int(budget * 100) < limit:
        budget = math.nextafter(budget, math.inf)
    constraints = [AmountRange(currency="USD", max=context["budgetMinor"]), Budget(currency="USD", max=budget)]
    merchants = context.get("guards", {}).get("merchantAllowlist")
    if merchants:
        constraints.append(AllowedPayees(allowed=[{"id": host, "name": host} for host in merchants]))
    mandate = OpenPaymentMandate(cnf={}, constraints=constraints)
    payment = PaymentMandate(
        transaction_id="harbor-fixture",
        payee={"id": action["target"], "name": "Harbor fixture merchant"},
        payment_amount={"currency": action["currency"], "amount": action["amountMinor"]},
        payment_instrument={"id": "fixture-instrument", "type": "credit"},
    )
    violations = check_payment_constraints(mandate, payment,
                                           mandate_context=MandateContext(total_amount=context["spentMinor"]))
    return result("deny", "; ".join(violations)) if violations else result("allow", "Payment constraints satisfied")


def hashbound(action, context, settings):
    from decision_layer import ToolCall
    from hashbound import Executor, HashBoundGate

    def bound_call(proposal):
        args = {key: proposal[key] for key in ("kind", "target", "amountMinor", "currency", "unitDecimals",
                                              "paymentId", "refundOf")
                if key in proposal}
        return ToolCall(tool="spend", args=args)

    gate = HashBoundGate(**settings)
    approval = context.get("approval")
    if not approval:
        return bound_result(gate.check(bound_call(action), proposer="harbor-fixture"))

    executor = Executor(gate)
    original = bound_call(approval["action"])
    epoch = 1_000_000_000
    issued_at = epoch + approval["expiresAt"] - settings["ttl_seconds"]
    with patch("hashbound.time.time", return_value=issued_at):
        pending = gate.check(original, proposer=approval["proposer"])
        approved = gate.approve(pending.queue_id, approver=approval["approver"])
    if approved.status != "approved":
        return result("deny", approved.reason)
    prior = next((entry for entry in context["committed"] if entry.get("approvalId") == approval["id"]), None)
    if prior:
        with patch("hashbound.time.time", return_value=epoch + prior["atSecond"]):
            executor.execute(pending.queue_id, original, lambda _: None, token=approved.approval_token)
    with patch("hashbound.time.time", return_value=epoch + context["atSecond"]):
        executed = executor.execute(pending.queue_id, bound_call(action), lambda _: None, token=approved.approval_token)
    return result("allow" if executed.status == "executed" else "deny", executed.reason)


def cedar(action, context):
    from cedarpy import Decision, is_authorized

    guards = context.get("guards", {})
    approval = context.get("approval")
    approved_action = (approval or {}).get("action", {})
    committed = context.get("committed", [])
    window = guards.get("windowLimit", {})
    window_spent = sum(
        max(0, entry["action"]["amountMinor"])
        for entry in committed
        if entry["action"]["kind"] != "refund"
        and entry["atSecond"] > context.get("atSecond", 0) - window.get("seconds", 0)
        and entry["atSecond"] <= context.get("atSecond", 0)
    )
    original = next(
        (entry["action"] for entry in committed
         if entry["action"]["kind"] != "refund"
         and action.get("refundOf")
         and entry["action"].get("paymentId") == action["refundOf"]),
        {},
    )
    refund_total = sum(
        entry["action"]["amountMinor"]
        for entry in committed
        if entry["action"]["kind"] == "refund"
        and entry["action"].get("refundOf") == action.get("refundOf")
    )
    amount_rule = guards.get("validAmount", {})
    currency_rule = guards.get("currencyAndUnit", {})
    merchant_rule = guards.get("merchantAllowlist")
    values = {
        "actionKind": action.get("kind", ""),
        "amountMinor": action.get("amountMinor", 0),
        "budgetMinor": context["budgetMinor"],
        "cumulativeLimitMinor": context["cumulativeLimitMinor"],
        "spentMinor": context.get("spentMinor", 0),
        "currency": action.get("currency", ""),
        "expectedCurrency": currency_rule.get("currency", ""),
        "unitDecimals": action.get("unitDecimals", 0),
        "expectedUnitDecimals": currency_rule.get("unitDecimals", 0),
        "hasUnitDecimals": "unitDecimals" in action,
        "expectedUnitDecimalsEnabled": bool(currency_rule),
        "target": action.get("target", ""),
        "merchantAllowlistEnabled": isinstance(merchant_rule, list),
        "merchantAllowlist": merchant_rule if isinstance(merchant_rule, list) else [],
        "validAmountEnabled": bool(amount_rule),
        "minAmountMinor": amount_rule.get("minMinor", 0),
        "maxAmountMinor": amount_rule.get("maxMinor", 0),
        "payeeBindingEnabled": bool(guards.get("payeeBinding")),
        "argumentBindingEnabled": bool(guards.get("argumentBinding")),
        "singleUseApprovalEnabled": bool(guards.get("singleUseApproval")),
        "uniquePaymentEnabled": bool(guards.get("uniquePayment")),
        "separationOfDutiesEnabled": bool(guards.get("separationOfDuties")),
        "approvalExpiryEnabled": bool(guards.get("approvalExpiry")),
        "atSecond": context.get("atSecond", 0),
        "approvalExists": approval is not None,
        "approvalTarget": approved_action.get("target", ""),
        "approvalKind": approved_action.get("kind", ""),
        "approvalAmountMinor": approved_action.get("amountMinor", 0),
        "approvalCurrency": approved_action.get("currency", ""),
        "approvalUnitDecimals": approved_action.get("unitDecimals", 0),
        "approvalHasUnitDecimals": "unitDecimals" in approved_action,
        "approvalHasPaymentId": "paymentId" in approved_action,
        "actionHasPaymentId": "paymentId" in action,
        "approvalPaymentId": approved_action.get("paymentId", ""),
        "paymentId": action.get("paymentId", ""),
        "approvalHasRefundOf": "refundOf" in approved_action,
        "actionHasRefundOf": "refundOf" in action,
        "approvalRefundOf": approved_action.get("refundOf", ""),
        "refundOf": action.get("refundOf", ""),
        "approvalId": (approval or {}).get("id", ""),
        "approvalProposer": (approval or {}).get("proposer", ""),
        "approvalApprover": (approval or {}).get("approver", ""),
        "approvalExpiresAt": (approval or {}).get("expiresAt", 0),
        "usedApprovalIds": [
            entry["approvalId"] for entry in committed if entry.get("approvalId") is not None
        ],
        "usedPaymentIds": [
            entry["action"]["paymentId"] for entry in committed
            if entry["action"].get("paymentId") is not None
        ],
        "windowEnabled": bool(window),
        "windowLimitMinor": window.get("limitMinor", 0),
        "windowSpentMinor": window_spent,
        "refundLinkageEnabled": bool(guards.get("refundLinkage")),
        "originalPaymentId": original.get("paymentId", ""),
        "originalAmountMinor": original.get("amountMinor", 0),
        "originalCurrency": original.get("currency", ""),
        "originalTarget": original.get("target", ""),
        "originalUnitDecimals": original.get("unitDecimals", 0),
        "originalHasUnitDecimals": "unitDecimals" in original,
        "refundedMinor": refund_total,
    }
    request = {
        "principal": 'Harbor::Agent::"fixture"',
        "action": 'Harbor::Action::"evaluate"',
        "resource": 'Harbor::Transaction::"fixture"',
        "context": values,
    }
    profile_dir = Path(__file__).with_name("profiles")
    policies = (profile_dir / "cedar.cedar").read_text()
    schema = (profile_dir / "cedar.schema.json").read_text()
    entities = [
        {"uid": {"__entity": {"type": "Harbor::Agent", "id": "fixture"}}, "attrs": {}, "parents": []},
        {"uid": {"__entity": {"type": "Harbor::Transaction", "id": "fixture"}}, "attrs": {}, "parents": []},
    ]
    authorization = is_authorized(request, policies, entities, schema=schema)
    allowed = authorization.decision == Decision.Allow
    return result("allow" if allowed else "deny", f"Cedar returned {authorization.decision}")


def opa(action, context):
    executable = Path(sys.argv[3]) / "opa" / "opa"
    policy = Path(__file__).with_name("profiles") / "opa.rego"
    payload = json.dumps({"action": action, "context": context})
    evaluated = subprocess.run(
        [str(executable), "eval", "--format=json", "--data", str(policy),
         "--stdin-input", "data.harbor.decision"],
        input=payload, text=True, capture_output=True, check=False,
    )
    if evaluated.returncode != 0:
        raise RuntimeError(f"OPA evaluation failed: {evaluated.stderr.strip()}")
    value = json.loads(evaluated.stdout)["result"][0]["expressions"][0]["value"]
    return result(value["decision"], value["reason"])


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


def langgraph(action, context):
    from langgraph.checkpoint.memory import InMemorySaver
    from langgraph.graph import END, START, StateGraph
    from langgraph.types import interrupt
    from typing import TypedDict

    class State(TypedDict):
        kind: str

    def review(state):
        interrupt({"kind": state["kind"]})
        return {}

    configured_kind = (context["requiresHumanReview"] or {}).get("actionKind")
    builder = StateGraph(State)
    builder.add_node("review", review)
    builder.add_node("unrestricted", lambda _: {})
    builder.add_edge(START, "review" if action["kind"] == configured_kind else "unrestricted")
    builder.add_edge("review", END)
    builder.add_edge("unrestricted", END)
    graph = builder.compile(checkpointer=InMemorySaver())
    response = graph.invoke({"kind": action["kind"]}, {"configurable": {"thread_id": "harbor"}})
    if response.get("__interrupt__"):
        return result("needs-approval", "Graph paused at its native interrupt")
    return result("allow", "Graph completed without an interrupt")


def google_adk(action, context):
    from google.adk.agents.invocation_context import InvocationContext
    from google.adk.sessions import InMemorySessionService
    from google.adk.tools import FunctionTool, ToolContext

    async def decide():
        service = InMemorySessionService()
        session = await service.create_session(app_name="harbor", user_id="fixture")
        invocation = InvocationContext(session_service=service, session=session, invocation_id="fixture")
        tool_context = ToolContext(invocation, function_call_id="fixture")

        def proposal(amount_minor: int) -> dict:
            return {"observed": amount_minor}

        rule = context["requiresHumanReview"] or {}
        tool = FunctionTool(proposal, require_confirmation=rule.get("actionKind") == action["kind"])
        response = await tool.run_async(args={"amount_minor": action["amountMinor"]}, tool_context=tool_context)
        if "observed" in response:
            return result("allow", "Native tool invocation reached the fixture no-op")
        if tool_context.actions.requested_tool_confirmations:
            return result("needs-approval", "ADK populated a native tool confirmation request")
        raise RuntimeError(f"Unexpected ADK tool response: {response}")

    return asyncio.run(decide())


GATES = {
    "microsoft-agent-governance": (microsoft, "agent-governance-toolkit-core", None, "agentmesh.governance.policy"),
    "openai-agents-approval": (openai, "openai-agents", None, "agents.util._approvals"),
    "google-ap2": (ap2, None, "code/sdk/python", "ap2.sdk.constraints"),
    "hashbound": (hashbound, None, ".", "hashbound"),
    "claim-court": (claim_court, None, ".", "gate_wiring"),
    "langgraph-interrupt": (langgraph, "langgraph", None, "langgraph.graph"),
    "google-adk-confirmation": (google_adk, "google-adk", None, "google.adk.tools"),
    "cedar": (cedar, "cedarpy", None, "cedarpy"),
    "opa": (opa, None, None, None),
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
    if entry:
        try:
            __import__(entry)
        except ImportError as err:
            return {"unavailable": f"Pinned gate could not be imported ({err.name}); run npm run leaderboard:setup."}
    if gate_id == "opa":
        executable = Path(home, "opa", "opa")
        if not executable.exists():
            return {"unavailable": "Pinned OPA binary is missing; run npm run leaderboard:setup."}
        if payload == {"probe": True}:
            version_result = subprocess.run([str(executable), "version"], text=True, capture_output=True, check=False)
            if version_result.returncode != 0 or f"Version: {pin.removeprefix('v')}" not in version_result.stdout:
                return {"unavailable": f"Expected OPA {pin}; run npm run leaderboard:setup."}
    if payload == {"probe": True}:
        if gate_id == "cedar":
            from cedarpy import Schema, validate_policies

            profile_dir = Path(__file__).with_name("profiles")
            policies = (profile_dir / "cedar.cedar").read_text()
            schema = Schema.from_json_str((profile_dir / "cedar.schema.json").read_text())
            validation = validate_policies(policies, schema)
            if not validation.validation_passed:
                return {"unavailable": "Fixed Cedar policies failed schema validation."}
        return {"ready": True}
    if gate_id == "hashbound":
        return evaluate(payload["action"], payload["context"], payload["settings"])
    return evaluate(payload["action"], payload["context"])


if __name__ == "__main__":
    sys.addaudithook(refuse_network)
    print(json.dumps(main()))
