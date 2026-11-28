import asyncio
from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
import inspect
import json
from pathlib import Path
import sys


def main():
    path = Path(sys.argv[1])
    sys.path.insert(0, str(path.parent))
    spec = spec_from_file_location("harbor_external_adapter", path)
    module = module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    payload = json.load(sys.stdin)
    if not callable(module.decide):
        raise TypeError("Expected a callable decide(action, context)")
    if payload.get("metadata"):
        return module.ADAPTER
    decision = module.decide(payload["action"], payload["context"])
    if inspect.isawaitable(decision):
        async def unwrap():
            return await decision

        return asyncio.run(unwrap())
    return decision


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        response = main()
    print(json.dumps(response))
