"""Windows-portability regression tests for the ``design-critique`` app.

Two call sites decide whether this app works on Windows at all, and each fails
*silently* rather than loudly when it is POSIX-only:

* ``backend.routes._run`` once spawned its capture child with a hardcoded
  ``start_new_session=True``. Windows ignores that flag outright, so the node →
  Chromium tree was never put in its own process group and the ``taskkill /T``
  had nothing to reap — a timed-out or cancelled scan leaked a headless Chromium
  per request. The child is now started by the gateway's own sandboxed run
  (``backend_sdk.run_sandboxed_async``), which picks the process group per
  platform and kills the whole tree on a timeout or a cancel; ``_run`` must not
  start a process itself.
* ``skills/design-critique/scripts/render.mjs`` looked for a browser in three
  POSIX paths only, so the Playwright fallback could never fire on Windows even
  with Chrome or Edge installed.
"""

from __future__ import annotations

import inspect
from pathlib import Path

import pytest

from backend import routes

# tests/test_windows_portability.py -> parents[1] is the app root.
APP_ROOT = Path(__file__).resolve().parents[1]
RENDER_MJS = APP_ROOT / "skills" / "design-critique" / "scripts" / "render.mjs"


# ---------------------------------------------------------------------------
# routes._run: the gateway's run owns the child's process group
# ---------------------------------------------------------------------------


def test_run_starts_no_process_of_its_own() -> None:
    """Guards the regression directly: a spawn here would choose its own flags."""
    src = inspect.getsource(routes._run)
    assert "sdk.run_sandboxed_async(" in src
    for spawn in ("create_subprocess", "start_new_session", "creationflags", "Popen"):
        assert spawn not in src, f"_run spawns a child itself ({spawn})"


# ---------------------------------------------------------------------------
# render.mjs: browser discovery must have a Windows branch
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def render_src() -> str:
    return RENDER_MJS.read_text(encoding="utf-8")


def test_render_script_looks_for_a_browser_on_windows(render_src: str) -> None:
    assert "process.platform === 'win32'" in render_src
    # Installs live under a per-user root or either Program Files root, and Edge
    # counts because it is Chromium and is present on a stock Windows machine.
    for token in ("LOCALAPPDATA", "PROGRAMFILES", "chrome.exe", "msedge.exe"):
        assert token in render_src, f"Windows browser discovery lost {token!r}"


def test_render_script_keeps_the_posix_candidates(render_src: str) -> None:
    # The Windows branch must not have displaced macOS/Linux discovery.
    assert "/Applications/Google Chrome.app" in render_src
    assert "/usr/bin/google-chrome" in render_src


def test_render_script_imports_the_path_helper_it_uses(render_src: str) -> None:
    """Windows candidates are built with path.join — an unimported join is a
    ReferenceError at the exact moment the Playwright fallback is needed, i.e.
    only on the machine that has no Playwright."""
    path_import = next((line for line in render_src.splitlines() if "from 'node:path'" in line), "")
    assert "join" in path_import, f"node:path import does not bring in join: {path_import!r}"
