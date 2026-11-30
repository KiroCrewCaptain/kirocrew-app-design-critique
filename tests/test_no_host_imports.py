"""What the backend takes from Kiro Crew, pinned.

The gateway's public surface for an app is the ``AppContext`` its hooks get, the
structural route records the registry accepts, and the public backend SDK
(``kiro_crew.apps.backend_sdk``) for the host controls no context seam carries.
A ``kiro_crew`` import of any other module pins the app to one wheel's private
module layout, and the first release that moves that module breaks every
installed copy at load time.

So: no backend module imports ``kiro_crew``, and the one module that names it,
``backend/_host.py``, names only the backend SDK package, whose names it resolves
one by one from its ``SDK_NAMES`` table, each at the App Kit level that publishes
it, with a refusing stand-in for each. A new reach into the host therefore changes
the table pinned below, in review.
"""

from __future__ import annotations

import ast
import tempfile
import unittest
from pathlib import Path

from backend import _host

BACKEND = Path(__file__).resolve().parents[1] / "backend"

#: Every backend SDK name the backend uses, with the App Kit level it needs
#: (``run_sandboxed_async`` at 17 for its ``max_output_bytes`` keyword).
PINNED = {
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


def _host_imports(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found += [a.name for a in node.names if a.name.split(".")[0] == "kiro_crew"]
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            if node.module.split(".")[0] == "kiro_crew":
                found.append(node.module)
        elif isinstance(node, ast.Call):
            # importlib.import_module("kiro_crew...") / __import__("kiro_crew...")
            name = getattr(node.func, "attr", None) or getattr(node.func, "id", None)
            if name in {"import_module", "__import__"} and node.args:
                arg = node.args[0]
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                    if arg.value.split(".")[0] == "kiro_crew":
                        found.append(arg.value)
    return found


def _kiro_crew_literals(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    return [
        node.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and node.value.startswith("kiro_crew")
    ]


class TestNoHostImports(unittest.TestCase):
    def test_no_backend_module_imports_kiro_crew(self) -> None:
        files = sorted(BACKEND.rglob("*.py"))
        self.assertTrue(files, "no backend modules found")
        for path in files:
            with self.subTest(module=path.relative_to(BACKEND.parent).as_posix()):
                self.assertEqual(_host_imports(path), [])

    def test_only_the_host_table_names_a_kiro_crew_module(self) -> None:
        for path in sorted(BACKEND.rglob("*.py")):
            with self.subTest(module=path.name):
                literals = _kiro_crew_literals(path)
                if path.name == "_host.py":
                    self.assertEqual(literals, ["kiro_crew.apps.backend_sdk"])
                else:
                    self.assertEqual(literals, [])

    def test_the_host_table_is_pinned(self) -> None:
        self.assertEqual(_host.BACKEND_SDK, "kiro_crew.apps.backend_sdk")
        self.assertEqual(_host.SDK_NAMES, PINNED)

    def test_every_host_name_has_a_stand_in(self) -> None:
        self.assertEqual(set(_host._STAND_INS), set(PINNED))

    def test_the_sandboxed_run_is_required_for_host_work(self) -> None:
        self.assertEqual(
            _host.REQUIRED_FOR_HOST_WORK, ("run_sandboxed_async", "OutputLimitExceeded")
        )

    def test_the_backend_reaches_the_sdk_only_through_the_table(self) -> None:
        # Every ``sdk.<name>`` the routes read is a pinned name, so no call can reach
        # a backend SDK name the level check and the stand-ins do not cover.
        tree = ast.parse((BACKEND / "routes.py").read_text(encoding="utf-8"))
        used = {
            node.attr
            for node in ast.walk(tree)
            if isinstance(node, ast.Attribute)
            and isinstance(node.value, ast.Name)
            and node.value.id == "sdk"
        }
        self.assertTrue(used)
        self.assertLessEqual(used, set(PINNED))

    def test_the_scan_sees_each_import_form(self) -> None:
        """The detector itself: every spelling it must catch is caught."""
        source = (
            "import kiro_crew\n"
            "import kiro_crew.apps as a\n"
            "from kiro_crew.executors import run_in_embed_pool\n"
            "import importlib\n"
            "importlib.import_module('kiro_crew.embeddings')\n"
            "__import__('kiro_crew')\n"
            "from . import kiro_crew_like\n"
            "import kiro_crewish\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "probe.py"
            path.write_text(source, encoding="utf-8")
            self.assertEqual(
                _host_imports(path),
                [
                    "kiro_crew",
                    "kiro_crew.apps",
                    "kiro_crew.executors",
                    "kiro_crew.embeddings",
                    "kiro_crew",
                ],
            )


if __name__ == "__main__":
    unittest.main()
