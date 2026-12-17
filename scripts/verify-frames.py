"""Local-only macOS test. Never export frames or drive the pointer."""

import json
import plistlib
import subprocess
import tempfile
import time
from threading import Timer
from pathlib import Path

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    app = root / "InputCheck.app"
    exe = app / "Contents/MacOS/InputCheck"
    exe.parent.mkdir(parents=True)
    (app / "Contents/Info.plist").write_bytes(
        plistlib.dumps(
            dict(
                CFBundleIdentifier="local.yukii.inputcheck",
                CFBundleExecutable=exe.name,
                CFBundleName=exe.name,
                CFBundlePackageType="APPL",
            )
        )
    )
    subprocess.run(
        ["swiftc", "scripts/mac-control-target.swift", "-o", exe], check=True
    )
    subprocess.run(["codesign", "-s", "-", "--force", app], check=True)
    target = subprocess.Popen([exe, root], stdout=subprocess.DEVNULL)
    try:
        time.sleep(1.4)
        assert (root / "active").exists()
        fence = root / "lease"
        fence.write_text("active")

        def observe(**extra):
            args = dict(
                pid=target.pid,
                bundle="local.yukii.inputcheck",
                visual=True,
                fence=str(fence),
                generation="active",
                expires=time.time() * 1000 + 30000,
            )
            out = subprocess.run(
                ["native/device-agent/target/release/yukii-automation-observe"],
                input=json.dumps({**args, **extra}),
                capture_output=True,
                text=True,
                timeout=3.5,
                check=True,
            )
            return json.loads(out.stdout)["value"] if out.stdout else None

        first = observe()
        assert first["jpeg"].startswith("/9j/")
        assert "controls" not in first
        combined = observe(includeControls=True)
        assert combined["jpeg"] and combined["launch"]
        assert any(item["role"] == "AXTextField" for item in combined["controls"])
        check = {key: first[key] for key in ("thumbnail", "window", "bounds")}
        assert observe(check=True, **check) is True
        (root / "move").touch()
        time.sleep(0.35)
        assert observe(check=True, **check) is False
        (root / "animate").touch()
        time.sleep(0.35)
        result = observe()
        assert result == {"unstable": True}, list(result or {})
        revoke = Timer(0.15, fence.write_text, args=("revoked",))
        revoke.start()
        try:
            assert observe() is None
        finally:
            revoke.join()
        assert observe() is None
        print("Stable, changed, animated and revoked window checks passed")
    finally:
        target.terminate()
        target.wait()
