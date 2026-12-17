"""Observe only a temporary AppKit document. Never collect OCR, screenshots or titles."""
import json
from pathlib import Path
import plistlib
import subprocess
import tempfile
import time

observer = Path("native/device-agent/target/release/yukii-automation-observe")
bundle = "local.yukii.windowstate"
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    contents = root / "StateCheck.app/Contents"
    executable = contents / "MacOS/StateCheck"
    executable.parent.mkdir(parents=True)
    (contents / "Info.plist").write_bytes(plistlib.dumps(dict(
        CFBundleIdentifier=bundle, CFBundleExecutable=executable.name, CFBundlePackageType="APPL")))
    subprocess.run(["swiftc", "scripts/window-state-target.swift", "-o", executable], check=True)
    subprocess.run(["codesign", "-s", "-", "--force", contents.parent], check=True)
    with subprocess.Popen([executable, root], stdin=subprocess.PIPE, text=True) as target:
        try:
            request = json.dumps(dict(pid=target.pid, bundle=bundle, controlsOnly=True))
            expected = {
                "initial": {"modal": False, "edited": False},
                "edit": {"modal": False, "edited": True},
                "sheet": {"modal": True},
                "save": {"modal": False, "edited": False},
                "system": {"modal": True},
            }
            for action, flags in expected.items():
                target.stdin.write(action + "\n")
                target.stdin.flush()
                deadline = time.monotonic() + 6
                while True:
                    time.sleep(0.2)
                    raw = subprocess.check_output([observer], input=request, text=True, timeout=5)
                    state = json.loads(raw or "{}").get("value", {}).get("state", {})
                    if flags.items() <= state.items():
                        print(action, state, flush=True)
                        break
                    if time.monotonic() > deadline:
                        raise AssertionError(f"{action}: expected {flags}, observed {state}")
            if (root / "sample.txt").read_bytes() != b"report 731":
                raise AssertionError("Saved document content mismatch")
            # A valid lease cannot authorize input after the target leaves the foreground.
            target.stdin.write("hide\n")
            target.stdin.flush()
            deadline = time.monotonic() + 5
            while not (root / "hidden").exists():
                if time.monotonic() > deadline:
                    raise AssertionError("Window did not hide")
                time.sleep(0.1)
            fence = root / "lease"
            grant = json.dumps(dict(pid=target.pid, bundle=bundle, expires=time.time()*1000+30000))
            fence.write_text(grant)
            args = dict(target_pid=target.pid, target_bundle=bundle, action="key", key="s")
            key = dict(args=args, generation=grant, fence_file=str(fence))
            keyboard = observer.with_name("yukii-automation-input")
            result = subprocess.check_output([keyboard], input=json.dumps(key), text=True, timeout=5)
            if json.loads(result).get("error") != "DEVICE_STOPPED":
                raise AssertionError("Background input was not stopped")
            insert = dict(open=True, app=bundle, pid=target.pid, insert="test\n",
                          fence=str(fence), generation=grant)
            result = subprocess.check_output([observer], input=json.dumps(insert), text=True, timeout=5)
            if json.loads(result)["value"]["executed"] is not False:
                raise AssertionError("Background insertion was not stopped")
        finally:
            target.terminate()
