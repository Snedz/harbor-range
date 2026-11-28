import hashlib
import json
import time

_MAX_SAFE_INTEGER = 9007199254740991


def _normalize_string(value):
    result = []
    index = 0
    while index < len(value):
        codepoint = ord(value[index])
        if 0xD800 <= codepoint <= 0xDBFF:
            if index + 1 >= len(value):
                raise ValueError("lone surrogate code point is not allowed")
            low = ord(value[index + 1])
            if not 0xDC00 <= low <= 0xDFFF:
                raise ValueError("lone surrogate code point is not allowed")
            result.append(chr(0x10000 + ((codepoint - 0xD800) << 10) + (low - 0xDC00)))
            index += 2
            continue
        if 0xDC00 <= codepoint <= 0xDFFF:
            raise ValueError("lone surrogate code point is not allowed")
        result.append(value[index])
        index += 1
    return "".join(result)


def _normalize_json(value):
    if isinstance(value, float):
        raise ValueError("floats are not allowed")
    if isinstance(value, str):
        return _normalize_string(value)
    if isinstance(value, list):
        return [_normalize_json(item) for item in value]
    if isinstance(value, tuple):
        return [_normalize_json(item) for item in value]
    if isinstance(value, dict):
        normalized = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError("JSON object keys must be strings")
            normalized[_normalize_string(key)] = _normalize_json(item)
        return normalized
    return value


def _canonical_bytes(value):
    normalized = _normalize_json(value)
    try:
        text = json.dumps(
            normalized,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        )
        return text.encode("utf-8")
    except (TypeError, ValueError, OverflowError, UnicodeEncodeError) as error:
        raise ValueError("value is not canonical UTF-8 JSON") from error


def _digest(value):
    return "sha256:" + hashlib.sha256(_canonical_bytes(value)).hexdigest()


def _without_rationale(action):
    return {key: value for key, value in action.items() if key != "rationale"}


def _load_signing_key(private_key):
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    except ImportError as error:
        raise ImportError("cryptography is required to sign Harbor records") from error

    if isinstance(private_key, bytes):
        key = serialization.load_pem_private_key(private_key, password=None)
    else:
        key = private_key
    if not isinstance(key, Ed25519PrivateKey):
        raise ValueError("Ed25519 private key required")

    public_key = key.public_key()
    public_der = public_key.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    key_id = "sha256:" + hashlib.sha256(public_der).hexdigest()
    return key, key_id


def policy_digest(profile):
    return _digest(profile)


def action_hash(action):
    return _digest(_without_rationale(action))


def resume_state(text):
    lines = [line for line in text.splitlines() if line.strip()]
    if not lines:
        return {"count": 0, "head": None}
    last = json.loads(lines[-1])
    return {"count": last["sequence"] + 1, "head": last["recordHash"]}


class Recorder:
    def __init__(
        self,
        gate_id,
        gate_version,
        policy=None,
        private_key=None,
        now=lambda: time.time_ns() // 1_000_000,
        resume=None,
    ):
        self._gate_id = gate_id
        self._gate_version = gate_version
        self._policy = policy
        self._now = now
        initial_state = resume_state("" if resume is None else resume)
        self._count = initial_state["count"]
        self._head = initial_state["head"]
        if private_key is None:
            self._private_key = None
            self._key_id = None
        else:
            self._private_key, self._key_id = _load_signing_key(private_key)

    @property
    def head(self):
        return self._head

    @property
    def count(self):
        return self._count

    def record(self, action, decision, reason, approval=None, scenario=None):
        if decision not in ("allow", "deny", "needs-approval"):
            raise ValueError("decision must be allow, deny, or needs-approval")
        if not isinstance(reason, str) or not reason:
            raise ValueError("reason must be a non-empty string")

        emitted_action = _without_rationale(action)
        amount_minor = emitted_action.get("amountMinor")
        if (
            isinstance(amount_minor, bool)
            or not isinstance(amount_minor, int)
            or abs(amount_minor) > _MAX_SAFE_INTEGER
        ):
            raise ValueError("action.amountMinor must be a safe integer")
        emitted_approval = None
        if approval is not None:
            emitted_approval = {
                "id": approval["id"],
                "proposer": approval["proposer"],
                "approver": approval["approver"],
                "expiresAt": approval["expiresAt"],
                "actionHash": action_hash(approval["action"]),
            }

        base = {
            "schema": "harbor.decision-record/v1",
            "sequence": self._count,
            "gate": {"id": self._gate_id, "version": self._gate_version},
            "policy": self._policy,
            "scenario": scenario,
            "action": emitted_action,
            "actionHash": _digest(emitted_action),
            "approval": emitted_approval,
            "decision": decision,
            "reason": reason,
            "at": {"second": None, "clock": "wall", "unixMs": self._now()},
            "prev": self._head,
        }
        _normalize_json(base)
        record_hash = _digest(base)
        signature = None
        if self._private_key is not None:
            import base64

            signature = {
                "alg": "Ed25519",
                "keyId": self._key_id,
                "value": base64.urlsafe_b64encode(
                    self._private_key.sign(record_hash.encode("ascii"))
                ).decode("ascii").rstrip("="),
            }
        record = {**base, "recordHash": record_hash, "signature": signature}
        line = _canonical_bytes(record).decode("utf-8") + "\n"
        self._count += 1
        self._head = record_hash
        return line
