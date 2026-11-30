"""The backend mounts its three routes on the gateway aiohttp app.

The probe-PNG cache /render reuses from /discover is tested in
``test_backend_routes_probe_cache.py``; the owner request and the job poll both
files use are in ``backend_routes_helpers.py``.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from backend import routes

from .backend_routes_helpers import H, _drain, _Req
from .host_double import FakeCtx


def test_register_routes_returns_the_builtins_route_table() -> None:
    # The gateway serves each relative path under /api/apps/design-critique, so these
    # are the five method/path pairs the built-in mounted, at the same URLs.
    table = routes.register_routes(FakeCtx())
    assert {(r.method, r.path) for r in table} == {
        ("GET", "/method"),
        ("POST", "/discover"),
        ("POST", "/render"),
        ("GET", "/discover"),
        ("GET", "/render"),
    }
    assert len(table) == 5
    assert all(callable(r.handler) for r in table)


def test_register_routes_binds_the_contexts_data_dir(tmp_path: Path) -> None:
    # Every file the app writes goes under the data dir the hook context hands over.
    data = tmp_path / "home" / "apps" / "design-critique" / "data"
    ctx = FakeCtx(data_dir=data)
    routes.register_routes(ctx)
    assert routes._data_root() == data
    assert data.is_dir()
    assert routes._clones_dir() == data / "dc-clones"
    assert ctx.health.status == "healthy"


@pytest.mark.parametrize("given", [None, "", "relative/data"])
def test_no_absolute_data_dir_means_no_host_work(given: Any) -> None:
    # An empty or relative path would resolve against the gateway's working directory.
    ctx = FakeCtx(data_dir=given)
    routes.register_routes(ctx)
    assert routes._DATA_DIR is None
    assert "ctx.data_dir" in routes._host_missing()
    assert ctx.health.status == "degraded" and "ctx.data_dir" in ctx.health.issues[0]


def _fake_tool(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("", encoding="utf-8")
    return path


def test_node_inside_the_data_home_is_never_resolved(monkeypatch, host: Path, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    # A shim this app's own flow could drop, in its data dir or anywhere in the data
    # home that holds it, is refused; a node outside both resolves as before.
    for var in ("KIROCREW_SCRATCH", "TMPDIR"):
        monkeypatch.delenv(var, raising=False)
    found: dict[str, str] = {}
    monkeypatch.setattr(routes.shutil, "which", lambda name: found.get(name))
    data = routes._DATA_DIR
    assert data is not None and data.parents[2] == host
    for shim in (data / "bin" / "node", host / "bin" / "node"):
        found["node"] = str(_fake_tool(shim))
        assert routes._tool("node") is None, shim
    outside = _fake_tool(tmp_path / "toolchain" / "node")
    found["node"] = str(outside)
    assert routes._tool("node") == str(outside)


def test_only_http_urls_are_renderable() -> None:
    assert routes._is_http_url("https://example.com")
    assert routes._is_http_url("http://localhost:3000")
    # A file:// URL would turn the renderer into a local-file read primitive.
    assert not routes._is_http_url("file:///etc/passwd")
    assert not routes._is_http_url("ftp://host/x")


def test_resolve_vetted_returns_ips_and_blocks_internal() -> None:
    run = asyncio.run
    # Loopback is allowed for url-preview and the vetted IP is returned for pinning.
    assert "127.0.0.1" in (run(routes._resolve_vetted("http://127.0.0.1:3000/")) or [])
    # A clone (allow_loopback=False) refuses loopback; internal ranges refused too.
    assert run(routes._resolve_vetted("http://127.0.0.1/", allow_loopback=False)) is None
    assert run(routes._resolve_vetted("http://10.0.0.5/")) is None
    # Carrier-grade NAT is not is_private but must still be refused.
    assert run(routes._resolve_vetted("http://100.64.0.5/")) is None
    # Deprecated IPv6 site-local (fec0::/10) reports is_global True but is
    # internal — the allowlist invariant must still refuse it.
    assert run(routes._resolve_vetted("http://[fec0::1]/")) is None
    # A genuinely global IPv6 host is allowed.
    assert run(routes._resolve_vetted("http://[2606:2800:220:1:248:1893:25c8:1946]/")) is not None


def test_resolve_vetted_loopback_only_for_typed_loopback(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    run = asyncio.run

    def fake_gai(host, port, *a, **k):  # type: ignore[no-untyped-def]
        return [(2, 1, 6, "", ("127.0.0.1", port))]

    monkeypatch.setattr(routes.socket, "getaddrinfo", fake_gai)
    # A TYPED loopback host is allowed (the localhost preview).
    assert run(routes._resolve_vetted("http://localhost:3000/")) == ["127.0.0.1"]
    # An arbitrary hostname that merely RESOLVES to loopback is refused, so an
    # attacker name cannot front a localhost service.
    assert run(routes._resolve_vetted("http://evil.example/")) is None


def test_sweep_removes_probe_and_clones_keeps_render(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    aged = time.time() - routes._CLONE_TTL_SEC - 60
    for name in ("dc-probe-old", "dc-clones/repo-old", "dc-render-old"):
        d = tmp_path / name
        d.mkdir(parents=True, exist_ok=True)
        os.utime(d, (aged, aged))
    routes._sweep_clones()
    assert not (tmp_path / "dc-probe-old").exists()
    assert not (tmp_path / "dc-clones" / "repo-old").exists()
    # dc-render-* is referenced by saved critique history — must NOT be swept.
    assert (tmp_path / "dc-render-old").exists()


@pytest.mark.asyncio
async def test_malformed_ipv6_url_refused_not_crash() -> None:
    # A bad IPv6 authority makes urlparse raise ValueError; the guard must refuse
    # (return False) rather than let the exception crash discovery.
    for bad in ("http://[::1", "http://[gggg::]/", "http://[::1]:notaport/"):
        assert await routes._url_target_allowed(bad) is False


@pytest.mark.asyncio
async def test_clone_rejects_loopback_url() -> None:
    # A repo clone has no localhost-preview use, so loopback is refused there.
    ok = await routes._url_target_allowed("http://127.0.0.1:8080/repo.git", allow_loopback=False)
    assert ok is False


@pytest.mark.asyncio
async def test_url_allows_loopback_for_preview() -> None:
    ok = await routes._url_target_allowed("http://127.0.0.1:5173/", allow_loopback=True)
    assert ok is True


def test_script_env_pins_path_and_disables_git_prompt() -> None:
    env = routes._script_env()
    assert env["GIT_TERMINAL_PROMPT"] == "0"
    node = routes._tool("node")
    if node:
        # PATH is pinned to the resolved toolchain dir, not the ambient PATH.
        assert os.path.dirname(node) in env["PATH"].split(os.pathsep)


def test_credential_dirs_are_refused() -> None:
    assert routes._is_sensitive_dir(Path.home() / ".ssh")
    # Plain credential dot-dirs the is_sensitive_path floor does not enumerate.
    assert routes._is_sensitive_dir(Path.home() / ".gnupg")
    assert routes._is_sensitive_dir(Path("/Users/x/.docker/buildx"))
    # A normal project folder is not refused (intended product behaviour).
    assert not routes._is_sensitive_dir(Path("/Users/x/Developer/myapp"))


@pytest.mark.asyncio
async def test_render_rejects_non_object_picks() -> None:
    # {"picks": [null]} must not reach .get() on a non-dict and 500.
    resp = await H._handle_render(
        _Req({"kind": "local", "value": "/tmp", "picks": [None]})  # type: ignore[arg-type]
    )
    assert resp.status == 400


@pytest.mark.asyncio
async def test_render_rejects_overlong_field(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    # An overlong ref would raise OSError at the filesystem/exec layer (HTTP 500);
    # the handler must refuse it with 400 up front.
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    resp = await H._handle_render(
        _Req(
            {
                "kind": "url",
                "value": "https://example.com",
                "picks": [{"ref": "/" + "a" * 5000, "label": "x"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"field_too_long" in resp.body


@pytest.mark.asyncio
async def test_render_rejects_too_many_picks(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    resp = await H._handle_render(
        _Req(
            {
                "kind": "url",
                "value": "https://example.com",
                "picks": [{"ref": "/", "label": "x"}] * (routes._MAX_PICKS + 1),
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"too_many_picks" in resp.body


@pytest.mark.asyncio
async def test_render_rejects_nul_in_ref(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    # A NUL in a posted ref would make create_subprocess_exec raise ValueError
    # (HTTP 500); the handler must refuse it up front with 400.
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    resp = await H._handle_render(
        _Req(
            {
                "kind": "url",
                "value": "https://example.com",
                "picks": [{"ref": "/\x00", "label": "x"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"bad_ref" in resp.body


@pytest.mark.asyncio
async def test_render_rejects_repo_handle_escape(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    # A crafted "../.." handle must not let render escape the clones dir.
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    resp = await H._handle_render(
        _Req({"kind": "repo", "handle": "../../etc", "picks": [{"id": "a", "label": "A"}]})  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"bad_handle" in resp.body


def test_url_target_allows_loopback_blocks_internal() -> None:
    # Loopback is the advertised localhost-preview target; internal ranges and the
    # cloud-metadata endpoint are blocked; public and file:// are handled too.
    run = asyncio.run
    assert run(routes._url_target_allowed("http://127.0.0.1:3000/"))
    assert run(routes._url_target_allowed("https://93.184.216.34/"))
    assert not run(routes._url_target_allowed("http://169.254.169.254/"))
    assert not run(routes._url_target_allowed("http://10.0.0.5/"))
    assert not run(routes._url_target_allowed("file:///etc/passwd"))
    # A malformed authority (bad port) must be refused, not raise.
    assert not run(routes._url_target_allowed("http://host:notaport/"))


@pytest.mark.asyncio
async def test_discover_repo_rejects_non_http_url() -> None:
    # The git remote-helper RCE vector (`ext::sh -c …`) is refused before git runs.
    resp = await H._handle_discover(_Req({"kind": "repo", "value": "ext::sh -c id"}))  # type: ignore[arg-type]
    assert resp.status == 200
    assert isinstance(resp.body, bytes) and b"no-access" in resp.body


class _QReq:
    """Minimal stand-in exposing the .query mapping the GET status handler reads."""

    def __init__(self, job_id: str) -> None:
        self.query = {"job": job_id}


@pytest.mark.asyncio
async def test_job_registry_start_returns_id_and_poll_returns_result() -> None:
    async def work_ok() -> dict[str, Any]:
        return {"screens": [1, 2]}

    ok = await _drain(routes._start_job(work_ok))

    async def work_bad() -> dict[str, Any]:
        raise RuntimeError("boom")

    bad = await _drain(routes._start_job(work_bad))

    assert ok is not None and ok["status"] == "done" and ok["result"] == {"screens": [1, 2]}
    # A failing job records status=error with the message, never crashes the poll.
    assert bad is not None and bad["status"] == "error" and "boom" in (bad["error"] or "")


@pytest.mark.asyncio
async def test_job_status_unknown_id_is_404() -> None:
    resp = await H._handle_job_status(_QReq("does-not-exist"))  # type: ignore[arg-type]
    assert resp.status == 404
    assert isinstance(resp.body, bytes) and b"unknown_job" in resp.body


@pytest.mark.asyncio
async def test_discover_missing_field_is_400_synchronously() -> None:
    # Obvious bad input is rejected with 400 before any job starts.
    resp = await H._handle_discover(_Req({"kind": "repo"}))  # type: ignore[arg-type]
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"missing_field" in resp.body


@pytest.mark.asyncio
async def test_render_starts_a_job_then_poll_returns_the_screens(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    # The POST returns {job} synchronously (no capture inline); the detached job
    # runs the vetted command and the GET poll returns its result.
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")

    async def fake_resolve(u, allow_loopback=True):  # type: ignore[no-untyped-def]
        return ["93.184.216.34"]

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        # capture-site.mjs emits one JSON line per screen.
        return (0, '{"ok": true, "file": "/x/page.png", "label": "Page"}', "")

    monkeypatch.setattr(routes, "_resolve_vetted", fake_resolve)
    monkeypatch.setattr(routes, "_run", fake_run)

    resp = await H._handle_render(
        _Req(
            {
                "kind": "url",
                "value": "https://example.com",
                "picks": [{"ref": "/", "label": "Page"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes)
    started = json.loads(resp.body)
    assert "job" in started
    rec = await _drain(started["job"])
    assert rec is not None
    assert rec["status"] == "done"
    assert rec["result"]["screens"][0]["path"] == "/x/page.png"


@pytest.mark.asyncio
async def test_render_starts_a_job_even_when_bad_input_would_fail_later(
    monkeypatch, tmp_path  # type: ignore[no-untyped-def]
) -> None:
    # A bad ref (NUL) is still rejected 400 synchronously — the job path does not
    # swallow the input validation.
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    resp = await H._handle_render(
        _Req(
            {
                "kind": "url",
                "value": "https://example.com",
                "picks": [{"ref": "/\x00", "label": "x"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"bad_ref" in resp.body


# ── _run: the gateway's sandboxed run ──


def _patch_run_sandboxed(monkeypatch, outcome) -> list[dict[str, Any]]:  # type: ignore[no-untyped-def]
    """Replace the backend SDK's ``run_sandboxed_async``; record every call it gets.

    *outcome* is the ``CompletedProcess`` to return, or the exception to raise.
    """
    calls: list[dict[str, Any]] = []

    async def fake_run(argv, **kwargs):  # type: ignore[no-untyped-def]
        calls.append({"argv": list(argv), **kwargs})
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome

    monkeypatch.setattr(routes.sdk, "run_sandboxed_async", fake_run)
    return calls


@pytest.mark.asyncio
async def test_run_returns_rc_stdout_stderr(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    done = subprocess.CompletedProcess(["/usr/bin/node", "x"], 0, b"hello-out", b"warn-err")
    calls = _patch_run_sandboxed(monkeypatch, done)
    rc, out, err = await routes._run(["/usr/bin/node", "x"], timeout=5, env={"A": "1"})
    assert (rc, out, err) == (0, "hello-out", "warn-err")
    # One call, in the standard tier, with the caller's env and timeout and the
    # per-pipe cap, so the gateway kills a flooding child instead of buffering it.
    assert calls == [
        {
            "argv": ["/usr/bin/node", "x"],
            "mode": "standard",
            "env": {"A": "1"},
            "timeout": 5,
            "max_output_bytes": routes._MAX_OUTPUT_BYTES,
        }
    ]


@pytest.mark.asyncio
async def test_run_reports_a_child_stopped_at_the_output_cap_as_failed(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    over = routes.sdk.OutputLimitExceeded(["/usr/bin/git"], 4, b"xxxx", b"ee")
    _patch_run_sandboxed(monkeypatch, over)
    rc, out, err = await routes._run(["/usr/bin/git"], timeout=5)
    # What the child wrote before the cap is kept, and a nonzero status means a
    # clone stopped there is treated as failed and removed.
    assert rc != 0
    assert (out, err) == ("xxxx", "ee")


@pytest.mark.asyncio
async def test_run_raises_the_timeout_without_the_command_line(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    _patch_run_sandboxed(monkeypatch, subprocess.TimeoutExpired(["/usr/bin/node", "/secret/x"], 0))
    with pytest.raises(asyncio.TimeoutError) as raised:
        await routes._run(["/usr/bin/node", "/secret/x"], timeout=0)
    # A job reports str(exc) to the page; the overrun must not carry the argv.
    assert "/secret/x" not in str(raised.value)


@pytest.mark.asyncio
async def test_run_lets_a_cancel_reach_the_gateway(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    # The gateway's run kills the child tree on a cancel; _run must not swallow it.
    _patch_run_sandboxed(monkeypatch, asyncio.CancelledError())
    with pytest.raises(asyncio.CancelledError):
        await routes._run(["/usr/bin/node", "x"], timeout=5)


# ── GET /method ──


@pytest.mark.asyncio
async def test_handle_method_returns_checklist(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    (tmp_path / "frameworks").mkdir()
    (tmp_path / "frameworks" / "main-checklist.md").write_text("# rubric", encoding="utf-8")
    monkeypatch.setattr(routes, "_SKILL_DIR", tmp_path)
    resp = await H._handle_method(_Req({}))  # type: ignore[arg-type]
    assert resp.status == 200
    assert isinstance(resp.body, bytes) and b"rubric" in resp.body


@pytest.mark.asyncio
async def test_handle_method_missing_files_is_500(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_SKILL_DIR", tmp_path / "does-not-exist")
    resp = await H._handle_method(_Req({}))  # type: ignore[arg-type]
    assert resp.status == 500
    assert isinstance(resp.body, bytes) and b"method_missing" in resp.body


# ── _discover_from_dir ──


@pytest.mark.asyncio
async def test_discover_from_dir_no_node(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: None)
    out = await routes._discover_from_dir(Path("/tmp/proj"), handle="h1")
    assert out["blocked"]["reason"] == "other"
    assert "node is not installed" in out["blocked"]["detail"]
    assert out["screens"] == [] and out["handle"] == "h1"


@pytest.mark.asyncio
async def test_discover_from_dir_builds_screens_and_flows(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        if any("discover-routes" in c for c in cmd):
            return (
                0,
                json.dumps(
                    {
                        "framework": "React",
                        "routing": "file",
                        "routes": [
                            {"path": "/"},
                            {"path": "/about"},
                            {"path": "/about/team"},
                            {"path": ""},
                        ],
                        "notes": ["a note"],
                    }
                ),
                "",
            )
        # capture-build probe: one screen renders; a gate blocks the rest.
        return (
            0,
            json.dumps(
                {
                    "screens": [{"route": "/"}],
                    "blockedBy": {"onScreens": 2, "ofScreens": 3, "likely": "login"},
                    "buildDir": None,
                    "notes": ["no build dir"],
                }
            ),
            "",
        )

    monkeypatch.setattr(routes, "_run", fake_run)
    out = await routes._discover_from_dir(tmp_path / "proj", handle="clone1")
    assert out["framework"] == "React"
    assert out["note"] == "a note"
    ids = [s["id"] for s in out["screens"]]
    assert any(i.endswith("-about") or "about" in i for i in ids)
    # "/" probed True; the others default canSee False.
    home = next(s for s in out["screens"] if s["ref"] == "/")
    assert home["canSee"] is True
    # about + about/team share the top-level group -> one guessed flow.
    assert any(f["label"] == "about" and f["basis"] == "guess" for f in out["flows"])
    assert any("blocked by a login" in c for c in out["cannotSee"])
    assert "no build dir" in out["cannotSee"]


@pytest.mark.asyncio
async def test_discover_from_dir_bad_discover_json_no_routes(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        return (0, "not json", "boom")

    monkeypatch.setattr(routes, "_run", fake_run)
    out = await routes._discover_from_dir(tmp_path / "proj", handle="h")
    # Bad JSON -> default disc with no routes -> no probe, empty screens.
    assert out["screens"] == [] and out["flows"] == []


# ── _discover_repo_job ──


@pytest.mark.asyncio
async def test_discover_repo_job_clone_ok_delegates(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        # The last argv entry is the clone target dir; create it so exists() passes.
        os.makedirs(cmd[-1], exist_ok=True)
        return (0, "", "")

    async def fake_discover(directory, handle):  # type: ignore[no-untyped-def]
        return {"screens": [{"id": "00-x"}], "handle": handle}

    monkeypatch.setattr(routes, "_run", fake_run)
    monkeypatch.setattr(routes, "_discover_from_dir", fake_discover)
    out = await routes._discover_repo_job(
        "https://example.com/r.git", ["93.184.216.34"], "/usr/bin/git"
    )
    assert out["screens"] == [{"id": "00-x"}]


@pytest.mark.asyncio
async def test_discover_repo_job_clone_failure_blocked(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        return (128, "", "fatal: repository not found")

    monkeypatch.setattr(routes, "_run", fake_run)
    out = await routes._discover_repo_job(
        "https://example.com/r.git", ["93.184.216.34"], "/usr/bin/git"
    )
    assert out["blocked"]["reason"] == "no-access"
    assert "repository not found" in out["blocked"]["detail"]


@pytest.mark.asyncio
async def test_discover_repo_job_resolves_clones_dir_off_the_loop(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    # _clones_dir() reaches the data dir and mkdirs; it must not run on the loop thread.
    loop_thread = threading.get_ident()
    seen: list[int] = []

    def fake_clones_dir() -> Path:
        seen.append(threading.get_ident())
        return tmp_path

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        return (128, "", "fatal: repository not found")

    monkeypatch.setattr(routes, "_clones_dir", fake_clones_dir)
    monkeypatch.setattr(routes, "_run", fake_run)
    await routes._discover_repo_job("https://example.com/r.git", ["93.184.216.34"], "/usr/bin/git")
    assert seen and all(t != loop_thread for t in seen)


# ── POST /discover: every kind branch ──


@pytest.mark.asyncio
async def test_discover_invalid_json_body(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    resp = await H._handle_discover(_Req("not a dict"))  # type: ignore[arg-type]
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"body_not_object" in resp.body


@pytest.mark.asyncio
async def test_discover_value_too_long(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    resp = await H._handle_discover(
        _Req({"kind": "repo", "value": "http://x/" + "a" * 5000})  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"field_too_long" in resp.body


@pytest.mark.asyncio
async def test_discover_figma_is_routed_to_screenshots(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    resp = await H._handle_discover(_Req({"kind": "figma", "value": "file123"}))  # type: ignore[arg-type]
    assert resp.status == 200
    assert isinstance(resp.body, bytes) and b"figma-export-needed" in resp.body


@pytest.mark.asyncio
async def test_discover_repo_starts_job(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_resolve(u, allow_loopback=True):  # type: ignore[no-untyped-def]
        return ["93.184.216.34"]

    monkeypatch.setattr(routes, "_resolve_vetted", fake_resolve)
    monkeypatch.setattr(routes, "_tool", lambda name: "/usr/bin/git")
    monkeypatch.setattr(routes, "_start_job", lambda work: "job-repo")
    resp = await H._handle_discover(
        _Req({"kind": "repo", "value": "https://example.com/r.git"})  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes)
    assert json.loads(resp.body)["job"] == "job-repo"


@pytest.mark.asyncio
async def test_discover_repo_internal_host_blocked(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_resolve(u, allow_loopback=True):  # type: ignore[no-untyped-def]
        return None

    monkeypatch.setattr(routes, "_resolve_vetted", fake_resolve)
    resp = await H._handle_discover(
        _Req({"kind": "repo", "value": "https://10.0.0.1/r.git"})  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes) and b"public host" in resp.body


@pytest.mark.asyncio
async def test_discover_repo_git_unavailable(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_resolve(u, allow_loopback=True):  # type: ignore[no-untyped-def]
        return ["93.184.216.34"]

    monkeypatch.setattr(routes, "_resolve_vetted", fake_resolve)
    monkeypatch.setattr(routes, "_tool", lambda name: None)
    resp = await H._handle_discover(
        _Req({"kind": "repo", "value": "https://example.com/r.git"})  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes) and b"git is not available" in resp.body


@pytest.mark.asyncio
async def test_discover_repo_resolves_git_off_the_loop(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    # _tool("git") stats the trusted dirs; only the thread moves, the resolution is the same.
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    loop_thread = threading.get_ident()
    seen: list[tuple[str, int]] = []

    async def fake_resolve(u, allow_loopback=True):  # type: ignore[no-untyped-def]
        return ["93.184.216.34"]

    def fake_tool(name: str) -> str:
        seen.append((name, threading.get_ident()))
        return "/usr/bin/git"

    monkeypatch.setattr(routes, "_resolve_vetted", fake_resolve)
    monkeypatch.setattr(routes, "_tool", fake_tool)
    monkeypatch.setattr(routes, "_start_job", lambda work: "job-repo")
    resp = await H._handle_discover(
        _Req({"kind": "repo", "value": "https://example.com/r.git"})  # type: ignore[arg-type]
    )
    assert isinstance(resp.body, bytes) and json.loads(resp.body)["job"] == "job-repo"
    assert [n for n, _ in seen] == ["git"]
    assert all(t != loop_thread for _, t in seen)


@pytest.mark.asyncio
async def test_discover_local_protected_path(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    resp = await H._handle_discover(
        _Req({"kind": "local", "value": str(Path.home() / ".ssh")})  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes) and b"protected" in resp.body


@pytest.mark.asyncio
async def test_discover_local_not_found(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    resp = await H._handle_discover(
        _Req({"kind": "local", "value": str(tmp_path / "nope")})  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes) and b"not-found" in resp.body


@pytest.mark.asyncio
async def test_discover_local_exists_starts_job(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    monkeypatch.setattr(routes, "_start_job", lambda work: "job-local")
    proj = tmp_path / "proj"
    proj.mkdir()
    resp = await H._handle_discover(_Req({"kind": "local", "value": str(proj)}))  # type: ignore[arg-type]
    assert resp.status == 200
    assert isinstance(resp.body, bytes)
    assert json.loads(resp.body)["job"] == "job-local"


@pytest.mark.asyncio
async def test_discover_url_allowed_returns_one_screen(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_allowed(u, allow_loopback=True):  # type: ignore[no-untyped-def]
        return True

    monkeypatch.setattr(routes, "_url_target_allowed", fake_allowed)
    resp = await H._handle_discover(
        _Req({"kind": "url", "value": "https://example.com"})  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes)
    body = json.loads(resp.body)
    assert body["screens"][0]["id"] == "page"
    assert body["handle"] == "url:https://example.com"


@pytest.mark.asyncio
async def test_discover_url_internal_blocked(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_allowed(u, allow_loopback=True):  # type: ignore[no-untyped-def]
        return False

    monkeypatch.setattr(routes, "_url_target_allowed", fake_allowed)
    resp = await H._handle_discover(
        _Req({"kind": "url", "value": "http://10.0.0.1"})  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes) and b"internal/private host" in resp.body


@pytest.mark.asyncio
async def test_discover_unknown_kind(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    resp = await H._handle_discover(_Req({"kind": "zip", "value": "x"}))  # type: ignore[arg-type]
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"bad_kind" in resp.body


# ── _render_capture_job ──


@pytest.mark.asyncio
async def test_render_capture_job_repo_shapes_screens(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    out_dir = tmp_path / "dc-render-1"
    out_dir.mkdir()

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        return (
            0,
            json.dumps(
                {
                    "screens": [{"route": "/", "path": "/x/home.png"}],
                    "blockedBy": {"onScreens": 1},
                }
            ),
            "",
        )

    monkeypatch.setattr(routes, "_run", fake_run)
    res = await routes._render_capture_job(
        "repo", ["node", "cap"], out_dir, ["/", "/missing"], ["Home", "Missing"]
    )
    assert res["screens"][0]["path"] == "/x/home.png"
    assert res["screens"][0]["step"] == 1
    # ref not returned by the capture -> couldNotSee; gate note also appended.
    assert "Missing" in res["couldNotSee"]
    assert any("login or consent gate" in c for c in res["couldNotSee"])
    # A successful screen means the dir is kept (referenced by history).
    assert out_dir.exists()


@pytest.mark.asyncio
async def test_render_capture_job_repo_bad_json_raises_and_cleans(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    out_dir = tmp_path / "dc-render-2"
    out_dir.mkdir()

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        return (0, "not json", "")

    monkeypatch.setattr(routes, "_run", fake_run)
    with pytest.raises(RuntimeError):
        await routes._render_capture_job("local", ["node"], out_dir, ["/"], ["Home"])
    # No screens produced -> the finally block drops the throwaway dir.
    assert not out_dir.exists()


@pytest.mark.asyncio
async def test_render_capture_job_url_parses_lines_and_cleans_on_empty(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    out_dir = tmp_path / "dc-render-3"
    out_dir.mkdir()

    async def fake_run(cmd, timeout, env=None):  # type: ignore[no-untyped-def]
        # One blank line, one non-JSON line, one failed record -> no screens.
        return (0, "\nnot-json\n" + json.dumps({"ok": False, "label": "Broken"}), "")

    monkeypatch.setattr(routes, "_run", fake_run)
    res = await routes._render_capture_job("url", ["node"], out_dir, ["/"], ["Page"])
    assert res["screens"] == []
    assert "Broken" in res["couldNotSee"]
    assert not out_dir.exists()


# ── POST /render: remaining branches ──


@pytest.mark.asyncio
async def test_render_missing_picks(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    resp = await H._handle_render(_Req({"kind": "url", "value": "https://example.com"}))  # type: ignore[arg-type]
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"missing_picks" in resp.body


@pytest.mark.asyncio
async def test_render_node_missing(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: None)
    resp = await H._handle_render(
        _Req({"kind": "url", "value": "https://example.com", "picks": [{"ref": "/", "label": "x"}]})  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"node_missing" in resp.body


@pytest.mark.asyncio
async def test_render_local_starts_job(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    monkeypatch.setattr(routes, "_start_job", lambda work: "job-r-local")
    proj = tmp_path / "proj"
    proj.mkdir()
    resp = await H._handle_render(
        _Req(
            {
                "kind": "local",
                "value": str(proj),
                "handle": f"local:{proj}",
                "picks": [{"ref": "/", "label": "Home"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes)
    assert json.loads(resp.body)["job"] == "job-r-local"


@pytest.mark.asyncio
async def test_render_local_protected_path(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    resp = await H._handle_render(
        _Req(
            {
                "kind": "local",
                "value": str(Path.home() / ".aws"),
                "picks": [{"ref": "/", "label": "x"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"protected_path" in resp.body


@pytest.mark.asyncio
async def test_render_local_handle_expired(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    resp = await H._handle_render(
        _Req(
            {
                "kind": "local",
                "value": str(tmp_path / "gone"),
                "picks": [{"ref": "/", "label": "x"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"handle_expired" in resp.body


@pytest.mark.asyncio
async def test_render_repo_handle_ok_starts_job(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    monkeypatch.setattr(routes, "_start_job", lambda work: "job-r-repo")
    (tmp_path / "dc-clones" / "clone42").mkdir(parents=True)
    resp = await H._handle_render(
        _Req(
            {
                "kind": "repo",
                "handle": "clone42",
                "picks": [{"ref": "/", "label": "Home"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes)
    assert json.loads(resp.body)["job"] == "job-r-repo"


@pytest.mark.asyncio
async def test_render_url_full_url_pick_and_resolve(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)
    monkeypatch.setattr(routes, "_start_job", lambda work: "job-r-url")

    async def fake_resolve(u, allow_loopback=True):  # type: ignore[no-untyped-def]
        return ["93.184.216.34"]

    monkeypatch.setattr(routes, "_resolve_vetted", fake_resolve)
    resp = await H._handle_render(
        _Req(
            {
                "kind": "url",
                "value": "",
                "picks": [{"ref": "https://other.example/x", "label": "X"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 200
    assert isinstance(resp.body, bytes)
    assert json.loads(resp.body)["job"] == "job-r-url"


@pytest.mark.asyncio
async def test_render_url_internal_blocked(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    monkeypatch.setattr(routes, "_data_root", lambda: tmp_path)

    async def fake_resolve(u, allow_loopback=True):  # type: ignore[no-untyped-def]
        return None

    monkeypatch.setattr(routes, "_resolve_vetted", fake_resolve)
    resp = await H._handle_render(
        _Req(
            {
                "kind": "url",
                "value": "http://10.0.0.1",
                "picks": [{"ref": "/", "label": "x"}],
            }
        )  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"bad_url" in resp.body


@pytest.mark.asyncio
async def test_render_bad_kind(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(routes, "_node", lambda: "/usr/bin/node")
    resp = await H._handle_render(
        _Req({"kind": "figma", "value": "x", "picks": [{"ref": "/", "label": "x"}]})  # type: ignore[arg-type]
    )
    assert resp.status == 400
    assert isinstance(resp.body, bytes) and b"bad_kind" in resp.body


# ── GET job status: done + error branches ──


@pytest.mark.asyncio
async def test_job_status_done_returns_result() -> None:
    async def work_ok() -> dict[str, Any]:
        return {"screens": ["a"]}

    rec = await _drain(routes._start_job(work_ok))
    assert rec is not None
    # find the job id again via a fresh status call
    # (start_job returns the id; re-run to grab it deterministically)
    job_id = routes._start_job(lambda: work_ok())
    await _drain(job_id)
    resp = await H._handle_job_status(_QReq(job_id))  # type: ignore[arg-type]
    assert resp.status == 200
    assert isinstance(resp.body, bytes)
    assert json.loads(resp.body)["status"] == "done"


@pytest.mark.asyncio
async def test_job_status_error_returns_message() -> None:
    async def work_bad() -> dict[str, Any]:
        raise RuntimeError("kaboom")

    job_id = routes._start_job(work_bad)
    await _drain(job_id)
    resp = await H._handle_job_status(_QReq(job_id))  # type: ignore[arg-type]
    assert resp.status == 200
    assert isinstance(resp.body, bytes)
    body = json.loads(resp.body)
    assert body["status"] == "error" and "kaboom" in body["error"]


def test_a_complete_level_1_gateway_reports_healthy() -> None:
    ctx = FakeCtx()
    routes.register_routes(ctx)
    assert ctx.health.status == "healthy"
    assert ctx.health.issues == []
