"""Every place this app reaches into the Kiro Crew gateway, in one module.

An external app's Python runs inside the gateway process. This app's own code
never names a ``kiro_crew`` module; what it takes from the gateway comes through
this file, in two kinds:

1. **App Kit seams** (level 1), read off the hook context with ``getattr``:

   - routes: a local frozen dataclass with ``method`` / ``path`` / ``handler``,
     which a level-1 ``RouteRegistry`` accepts structurally;
   - ``ctx.require_owner(request, operation)``: the host's own owner gate. It
     audits a denial as ``<app>.<operation>``. Without it every dashboard caller
     is refused, the owner included (fail closed);
   - ``ctx.data_dir``: this app's own data directory, the only place it writes
     (clones, probe captures and rendered screens).

2. **The public backend SDK** (``kiro_crew.apps.backend_sdk``, :data:`SDK_NAMES`),
   for the controls no context seam carries: the sandboxed subprocess run, the
   trusted ``git``, the public-address rule, the credential-path floor and two
   link-safe filesystem helpers. Each name is the gateway's own control, by
   reference, so a check the gateway tightens reaches this app with the wheel.
   Each one is resolved on its own, only from a gateway whose ``SDK_LEVEL``
   publishes it, and has a stand-in for a gateway that does not. A security
   stand-in always refuses: no sandboxed run means no subprocess, no trusted git
   means no clone, no address rule means no address is public, no path floor means
   every local path is protected. ``tests/test_no_host_imports.py`` pins this
   table, so a new reach into the host cannot be added without that test changing.

No private ``kiro_crew`` name is reached. ``missing()`` names what the running
gateway did not provide, and ``register_routes`` reports it through
``ctx.health``.
"""

from __future__ import annotations

import importlib
import os
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Awaitable, Callable

from aiohttp import web

#: The App Kit seam level this app is written against.
REQUIRED_SDK_LEVEL = 1

#: The gateway's public backend SDK package (App Kit level 7 and later).
BACKEND_SDK = "kiro_crew.apps.backend_sdk"

Handler = Callable[[web.Request, Any], Awaitable[web.StreamResponse]]


@dataclass(frozen=True)
class Route:
    """One ``hooks.routes`` record, accepted structurally by the gateway."""

    method: str
    path: str
    handler: Handler


def sdk_level(ctx: Any) -> int:
    """The seam level the gateway reports; 0 for a gateway that predates the field."""
    level = getattr(ctx, "sdk_level", 0)
    return level if isinstance(level, int) and not isinstance(level, bool) else 0


def _owner_denied() -> web.Response:
    return web.json_response(
        {"error": "owner authorization required", "code": "owner_only"}, status=403
    )


async def require_owner(ctx: Any, request: web.Request, operation: str) -> web.StreamResponse | None:
    """``None`` when the caller is the dashboard owner, else the refusal to return.

    *operation* is bare (``"discover"``): the host prefixes the app's own name
    when it audits a denial. A gateway without the seam refuses everyone.
    """
    gate = getattr(ctx, "require_owner", None)
    if not callable(gate):
        return _owner_denied()
    return await gate(request, operation)


class HostUnavailable(RuntimeError):
    """The running gateway does not provide a host control this work needs."""


# ── the public backend SDK ──
#
# name -> the App Kit level that publishes it in the form this app uses it.
# ``run_sandboxed_async`` is published at level 7, but this app always passes its
# ``max_output_bytes`` keyword, which (with ``OutputLimitExceeded``) is level 17.
SDK_NAMES: dict[str, int] = {
    "run_sandboxed_async": 17,
    "OutputLimitExceeded": 17,
    "trusted_git_bin": 18,
    "address_is_not_public": 14,
    "DENIED_ROOT_PARTS": 17,
    "is_sensitive_path": 7,
    "contains_sensitive_path": 7,
    "is_link_or_junction": 7,
    "rmtree_force": 7,
}

#: The names without which this app starts no subprocess.
REQUIRED_FOR_HOST_WORK: tuple[str, ...] = ("run_sandboxed_async", "OutputLimitExceeded")


async def _refused_run(*_args: Any, **_kwargs: Any) -> Any:
    raise HostUnavailable("this Kiro Crew does not provide run_sandboxed_async")


class _NotProvidedError(Exception):
    """Stands in for ``OutputLimitExceeded``: never raised, so ``except`` never matches."""


def _is_link_or_junction(path: str | os.PathLike[str]) -> bool:
    try:
        return os.path.islink(path) or os.path.isjunction(path)
    except OSError:
        return True


def _rmtree_force(path: str | os.PathLike[str]) -> bool:
    shutil.rmtree(path, ignore_errors=True)
    return not os.path.lexists(path)


def _always_protected(_path: str) -> bool:
    return True


def _never_public(_address: str) -> bool:
    return True


#: What each name is when the gateway lacks it. Security names refuse:
#: ``DENIED_ROOT_PARTS`` is ``None``, which the local-target check reads as "refuse".
_STAND_INS: dict[str, Any] = {
    "run_sandboxed_async": _refused_run,
    "OutputLimitExceeded": _NotProvidedError,
    # No trusted resolver: no git binary, so no clone.
    "trusted_git_bin": lambda: None,
    "address_is_not_public": _never_public,
    "DENIED_ROOT_PARTS": None,
    "is_sensitive_path": _always_protected,
    "contains_sensitive_path": _always_protected,
    "is_link_or_junction": _is_link_or_junction,
    "rmtree_force": _rmtree_force,
}


class Surface:
    """The backend SDK names this app uses, each resolved on its own.

    A plain attribute bag, so a test can replace one name with
    ``monkeypatch.setattr``. ``provided`` records which names came from the
    gateway rather than from a stand-in.
    """

    def __init__(self, values: dict[str, Any], provided: frozenset[str]) -> None:
        self.provided = provided
        for key, value in values.items():
            setattr(self, key, value)

    def __repr__(self) -> str:
        return f"<backend SDK: {sorted(self.provided)} provided>"


def _gateway_level(module: Any) -> int:
    level = getattr(module, "SDK_LEVEL", 0)
    return level if isinstance(level, int) and not isinstance(level, bool) else 0


def _resolve() -> Surface:
    try:
        module: Any = importlib.import_module(BACKEND_SDK)
    except Exception:  # noqa: BLE001 - any import failure means "not provided"
        module = None
    level = _gateway_level(module) if module is not None else 0
    values: dict[str, Any] = {}
    provided: set[str] = set()
    for name, needed in SDK_NAMES.items():
        value = None
        if module is not None and level >= needed:
            try:
                value = getattr(module, name, None)
            except Exception:  # noqa: BLE001 - a name that fails to bind is not provided
                value = None
        if value is None:
            values[name] = _STAND_INS[name]
        else:
            values[name] = value
            provided.add(name)
    return Surface(values, frozenset(provided))


#: Resolved once, when the gateway loads this hook module.
SDK: Surface = _resolve()


def missing() -> list[str]:
    """``backend_sdk.<name>`` for every name the gateway did not provide."""
    return [f"backend_sdk.{name}" for name in SDK_NAMES if name not in SDK.provided]


def missing_for_host_work() -> list[str]:
    """The required names (``REQUIRED_FOR_HOST_WORK``) the gateway did not provide."""
    return [
        f"backend_sdk.{name}" for name in REQUIRED_FOR_HOST_WORK if name not in SDK.provided
    ]


def app_root() -> Path:
    """This app's root directory (the parent of ``backend/``)."""
    return Path(__file__).resolve().parents[1]
