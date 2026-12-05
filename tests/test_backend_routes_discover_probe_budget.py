"""Discovery's probe renders only the first routes; the rest must not be reported unrenderable.

``_discover_from_dir`` probes only the first routes of a project (one capture
subprocess under one shared timeout). A route the probe never asked about has not been
tried, so a project whose build rendered must not come back with those routes marked
``canSee: False`` ("needs a build or a running server"), because the picker disables
every such row and the person cannot select it.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from backend import routes

# Past the probe's window, so some routes are never probed.
_MANY = routes._PROBE_ROUTES + 5


def _capture_routes(cmd: list[str]) -> list[str]:
    arg = next(c for c in cmd if c.startswith("--routes="))
    return [r for r in arg[len("--routes=") :].split(",") if r]


def _fake_run(paths: list[str], asked: list[str], *, build_found: bool):  # type: ignore[no-untyped-def]
    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        if any("discover-routes" in c for c in cmd):
            payload = {
                "framework": "Next.js",
                "routing": "file-based",
                "routes": [{"path": p} for p in paths],
                "notes": [],
            }
            return 0, json.dumps(payload), ""
        asked.extend(_capture_routes(cmd))
        if not build_found:
            payload = {"buildDir": None, "screens": [], "notes": ["No built output found."]}
        else:
            payload = {
                "buildDir": None,
                "screens": [
                    {"route": r, "path": f"/srv/probe/{i}.png"}
                    for i, r in enumerate(asked)
                    if ":" not in r and "*" not in r
                ],
            }
        return 0, json.dumps(payload), ""

    return fake_run


def _by_ref(out: dict) -> dict[str, dict]:  # type: ignore[type-arg]
    return {s["ref"]: s for s in out["screens"]}


async def _discover(monkeypatch, tmp_path: Path, paths: list[str], *, build_found: bool):  # type: ignore[no-untyped-def]
    asked: list[str] = []
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    monkeypatch.setattr(routes, "_run", _fake_run(paths, asked, build_found=build_found))
    out = await routes._discover_from_dir(tmp_path / "proj", handle="local:/srv/proj")
    return out, asked


@pytest.mark.asyncio
async def test_routes_past_the_probe_budget_stay_selectable(monkeypatch, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    paths = [f"/page-{i:02d}" for i in range(_MANY)]

    out, asked = await _discover(monkeypatch, tmp_path, paths, build_found=True)

    never_probed = [p for p in paths if p not in asked]
    assert asked and never_probed, "the project must reach past the probe's window"
    seen = _by_ref(out)
    assert all(seen[p]["canSee"] for p in asked)
    assert [(seen[p]["canSee"], seen[p]["why"]) for p in never_probed] == [(True, "")] * len(
        never_probed
    )


@pytest.mark.asyncio
async def test_a_project_with_no_build_keeps_every_route_unrenderable(monkeypatch, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    paths = [f"/page-{i:02d}" for i in range(_MANY)]

    out, asked = await _discover(monkeypatch, tmp_path, paths, build_found=False)

    assert len(asked) < len(paths)
    assert {s["canSee"] for s in out["screens"]} == {False}


@pytest.mark.asyncio
async def test_a_route_the_capture_cannot_take_is_not_offered(monkeypatch, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    unusable = ["/zz/*", "/zz/:id", "/zz/a,b"]
    paths = [f"/page-{i:02d}" for i in range(_MANY)] + unusable

    out, asked = await _discover(monkeypatch, tmp_path, paths, build_found=True)

    plain = paths[_MANY - 1]
    assert plain not in asked and not set(unusable) & set(asked)
    seen = _by_ref(out)
    assert seen[plain]["canSee"] is True
    assert {p: seen[p]["canSee"] for p in unusable} == dict.fromkeys(unusable, False)


@pytest.mark.asyncio
async def test_a_small_project_is_unchanged(monkeypatch, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    paths = ["/", "/about"]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        if any("discover-routes" in c for c in cmd):
            return 0, json.dumps({"framework": "x", "routes": [{"path": p} for p in paths]}), ""
        return (
            0,
            json.dumps({"buildDir": None, "screens": [{"route": "/", "path": "/srv/p.png"}]}),
            "",
        )

    monkeypatch.setattr(routes, "_run", fake_run)
    out = await routes._discover_from_dir(tmp_path / "proj", handle="local:/srv/proj")

    seen = _by_ref(out)
    assert seen["/"]["canSee"] is True
    assert seen["/about"]["canSee"] is False
