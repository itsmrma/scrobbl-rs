#!/usr/bin/env python3
"""Exercise the built linux/amd64 image and generic Compose on disposable data."""
import argparse
import http.cookiejar
import hashlib
import json
import os
import re
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent.parent


def unexpected_diff_entries(diff_lines):
    """Return container diff lines that touch anything outside the documented writable set.

    /data is a bind mount and /tmp a tmpfs, so neither should create container-layer
    writes. Docker Compose `init: true` injects Docker's init binary (`docker-init`),
    which touches /usr, /usr/sbin, /sbin or /dev/init in the container layer upon creation.
    Any other change indicates an unexpected write to the read-only root filesystem.
    """
    allowed = re.compile(
        r"^[ACD] /(data|tmp)(/|$)|^[AC] /((usr/)?sbin|usr)?$|^A /(usr/)?sbin/docker-init$|^A /dev/init$"
    )
    return [line for line in diff_lines if line and not allowed.match(line)]


def verify_ai_backend(ai, ask, catalog_info, expected_backend="cpu"):
    """Assert that AI settings, Ask status, and catalog report the expected backend."""
    expected_label = "llama.cpp (CPU)"
    assert ai.get("backend") == expected_backend, ai
    assert ask.get("runtime_available") is True, ask
    assert catalog_info.get("backend") == expected_backend, catalog_info
    models = catalog_info.get("models") or []
    assert models and models[0].get("backend") == expected_label, catalog_info


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("--revision", required=True)
    parser.add_argument("--backend", choices=("cpu",), default="cpu")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="scrobbl-docker-") as temporary:
        directory = Path(temporary)
        data = directory / "data"
        data.mkdir()
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        origin = f"http://127.0.0.1:{port}"
        environment = {**os.environ, "SCROBBL_IMAGE": args.image, "SCROBBL_DATA_PATH": str(data),
                       "SCROBBL_EXTERNAL_ORIGIN": origin, "SCROBBL_HOST_IP": "127.0.0.1",
                       "SCROBBL_HOST_PORT": str(port), "SCROBBL_UID": "10001", "SCROBBL_GID": "10001"}
        compose = ["docker", "compose", "-f", str(ROOT / "compose.yaml"), "-p", f"scrobbl-smoke-{port}"]

        def docker(*arguments, capture=False):
            return subprocess.check_output(["docker", *arguments], text=True).strip() if capture else subprocess.check_call(["docker", *arguments])

        def stack(*arguments, capture=False):
            return subprocess.check_output([*compose, *arguments], env=environment, text=True).strip() if capture else subprocess.check_call([*compose, *arguments], env=environment)

        jar = http.cookiejar.CookieJar()
        client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        csrf = None
        full_container = None

        def request(path, payload=None, content_type="application/json"):
            headers = {"Origin": origin, "Content-Type": content_type}
            if csrf:
                headers["x-csrf-token"] = csrf
            body = payload if isinstance(payload, bytes) else json.dumps(payload).encode() if payload is not None else None
            with client.open(urllib.request.Request(origin + path, data=body, headers=headers), timeout=10) as response:
                return json.load(response)

        def ready():
            for _ in range(90):
                try:
                    return request("/api/session")
                except (OSError, urllib.error.URLError):
                    time.sleep(1)
            raise RuntimeError("Container failed to become ready")

        def wait_asset(asset_id, expected="ready"):
            for _ in range(90):
                result = request("/api/v1/recovery")
                asset = next(a for a in result["assets"] if a["id"] == asset_id)
                if asset["state"] == expected:
                    return asset
                if asset["state"] == "failed" and expected != "failed":
                    raise RuntimeError("Recovery operation unexpectedly failed")
                time.sleep(1)
            raise RuntimeError("Recovery operation did not finish")

        def download(asset_id):
            with client.open(origin + "/api/v1/recovery/" + asset_id, timeout=10) as response:
                return response.read()

        # Initialize a disposable bind mount using the same numeric identity as the default image.
        docker("run", "--rm", "--user", "0:0", "--entrypoint", "chown", "--volume", f"{data}:/data", args.image, "10001:10001", "/data")
        try:
            stack("config", "--quiet")
            stack("up", "-d", "--pull", "never")
            assert ready()["setup_required"]
            csrf = request("/api/setup", {"username":"owner","password": "disposable Docker smoke password 7!"})["csrf"]
            preferences = request("/api/v1/preferences")
            preferences["name"] = "Docker persistence smoke"
            request("/api/v1/preferences", {"preferences": preferences, "calendar_scope": "future"})
            row = {"ts": "2026-01-01T10:00:00Z", "ms_played": 180000,
                   "master_metadata_track_name": "Container smoke", "master_metadata_album_artist_name": "Synthetic",
                   "master_metadata_album_album_name": "Synthetic", "spotify_track_uri": "spotify:track:0000000000000000000001"}
            boundary = "scrobbl-smoke-boundary"
            multipart = (f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="smoke.json"\r\nContent-Type: application/json\r\n\r\n'
                         + json.dumps([row]) + f"\r\n--{boundary}--\r\n").encode()
            request("/api/import/spotify", multipart, f"multipart/form-data; boundary={boundary}")
            for _ in range(60):
                if request("/api/history")["total"] == 1:
                    break
                time.sleep(1)
            else:
                raise RuntimeError("Background import failed")
            container = stack("ps", "-q", "scrobbl", capture=True)
            docker("exec", container, "scrobbl-rs", "--healthcheck")
            version = docker("exec", container, "scrobbl-rs", "--version", capture=True)
            print(version)
            sqlite = re.search(r"^SQLite (\d+)\.(\d+)\.(\d+)$", version, re.MULTILINE)
            assert sqlite and tuple(map(int, sqlite.groups())) >= (3, 51, 3), version
            assert re.search(r"^SQLite source \d{4}-\d{2}-\d{2} .+ [0-9a-f]{64}$", version, re.MULTILINE), version
            labels = json.loads(docker("image", "inspect", args.image, capture=True))[0]["Config"]["Labels"]
            assert labels["org.opencontainers.image.revision"] == args.revision
            # The official image compiles the CPU-only runtime, keeps AI off until
            # consent, and stores model data under the writable /data volume even
            # though the container root filesystem is read-only.
            ai = request("/api/v1/ai/settings", {"enabled": True, "active_model": None,
                                                 "threads": 4, "unload_minutes": 15,
                                                 "model_dir": None})
            assert ai["enabled"] and ai["runtime_available"], ai
            assert ai["effective_model_dir"] == "/data/models", ai
            assert not ai["model_installed"], ai
            assert ai["message"] and "no model is selected" in ai["message"], ai
            ask = request("/api/v1/ask/status")
            assert ask["enabled"] and ask["runtime_available"] and not ask["model_ready"], ask
            catalog_info = request("/api/v1/ai/catalog")
            assert catalog_info["model_dir"] == "/data/models", catalog_info
            verify_ai_backend(ai, ask, catalog_info, args.backend)
            # The container user (10001) must be able to create and write the model
            # folder inside the /data volume. Create it through the container so
            # host-side ownership of the bind mount cannot make this check pass or
            # fail for the wrong reason.
            docker("exec", container, "sh", "-c", "mkdir -p /data/models && test -w /data/models")
            docker("exec", container, "sh", "-c", "test ! -w /usr/local/bin")
            # Recreate, not just restart: authentication, preferences, archive and jobs must survive.
            stack("up", "-d", "--force-recreate", "--pull", "never")
            assert ready()["authenticated"]
            assert request("/api/v1/preferences")["name"] == "Docker persistence smoke"
            assert request("/api/history")["total"] == 1
            restored_ai = request("/api/v1/ai/settings")
            assert restored_ai["enabled"] and restored_ai["effective_model_dir"] == "/data/models", restored_ai
            assert not request("/api/session")["setup_required"]
            export_id = request("/api/v1/recovery", {"kind": "export", "format": "json"})["id"]
            wait_asset(export_id)
            exported = json.loads(download(export_id))
            assert len(exported["listens"]) == 1
            assert exported["listens"][0]["observations"][0]["variants"][0]["occurrences"]
            backup_id = request("/api/v1/recovery", {"kind": "backup"})["id"]
            wait_asset(backup_id)
            package = download(backup_id)
            package_hash = hashlib.sha256(package).hexdigest()
            request("/api/v1/recovery/" + backup_id, {"action": "verify"})
            for _ in range(90):
                asset = wait_asset(backup_id)
                if asset["verified_at_ms"]:
                    break
                time.sleep(1)
            else:
                raise RuntimeError("Isolated backup trial did not succeed")
            uploaded = (f'--{boundary}\r\nContent-Disposition: form-data; name="backup"; filename="backup.zip"\r\nContent-Type: application/zip\r\n\r\n'.encode()
                        + package + f"\r\n--{boundary}--\r\n".encode())
            uploaded_id = request("/api/v1/recovery/upload", uploaded, f"multipart/form-data; boundary={boundary}")["id"]
            wait_asset(uploaded_id)
            # A post-snapshot preference must disappear on replacement, while existing saved
            # copies remain listed on the destination and the owner gets a new access store.
            preferences = request("/api/v1/preferences")
            preferences["name"] = "After backup"
            request("/api/v1/preferences", {"preferences": preferences, "calendar_scope": "future"})
            restored_password = "new Docker recovery owner password 7!"
            assert request("/api/v1/recovery/restore", {"asset_id": uploaded_id, "password": restored_password, "confirm_replace": True})["restart_required"]
            stack("up", "-d", "--force-recreate", "--pull", "never")
            session = ready()
            assert not session["setup_required"] and not session["authenticated"]
            csrf = request("/api/login", {"username":"owner","password": restored_password})["csrf"]
            assert request("/api/history")["total"] == 1
            assert request("/api/v1/preferences")["name"] == "Docker persistence smoke"
            assert request("/api/v1/recovery")["paused"]
            assert hashlib.sha256(download(backup_id)).hexdigest() == package_hash
            request("/api/v1/recovery/resume", {})
            assert not request("/api/v1/recovery")["paused"]
            container = stack("ps", "-q", "scrobbl", capture=True)
            inspection = json.loads(docker("inspect", container, capture=True))[0]
            assert inspection["Config"]["User"] == "10001:10001"
            assert inspection["HostConfig"]["ReadonlyRootfs"]
            # /data is a bind mount and /tmp a tmpfs, so neither appears in the
            # container layer. Any other change means the app wrote outside the
            # documented writable set and would fail on a read-only rootfs.
            changed = docker("diff", container, capture=True).splitlines()
            unexpected = unexpected_diff_entries(changed)
            assert not unexpected, unexpected
            docker("cp", f"{container}:/usr/share/scrobbl-rs", str(directory / "distribution"))
            manifest = json.loads((directory / "distribution/distribution.json").read_text())
            assert manifest["revision"] == args.revision
            assert any(p["name"] == "libsqlite3-sys" and p["target_build"] for p in manifest["cargo"])
            assert {"react", "react-dom", "material-icons"} <= {p["name"] for p in manifest["npm"]}
            docker("exec", container, "sh", "-c", "cd /usr/share/scrobbl-rs && sha256sum --check source.tar.gz.sha256")
            # Stop via SIGTERM; a SIGKILL fallback produces exit 137, which must not pass.
            stack("stop")
            stopped = json.loads(docker("inspect", container, capture=True))[0]
            assert stopped["State"]["ExitCode"] == 0, stopped["State"]
            # A real full filesystem, confined to a disposable 64 KiB tmpfs over backups.
            # Existing completed copies remain on the underlying bind mount.
            full_container = f"scrobbl-full-{port}"
            docker("run", "-d", "--name", full_container, "--read-only",
                   "--volume", f"{data}:/data", "--tmpfs", "/tmp:rw,size=16m,mode=1777",
                   "--tmpfs", "/data/backups:rw,size=64k,uid=10001,gid=10001,mode=0700",
                   "--publish", f"127.0.0.1:{port}:3210", "--env", f"SCROBBL_EXTERNAL_ORIGIN={origin}", args.image)
            ready()
            csrf = request("/api/login", {"username":"owner","password": restored_password})["csrf"]
            full_id = request("/api/v1/recovery", {"kind": "backup"})["id"]
            failed = wait_asset(full_id, "failed")
            assert request("/api/history")["total"] == 1
            assert request("/api/v1/activities/" + failed["job_id"])["activity"]["state"] == "failed"
            docker("stop", full_container)
            docker("rm", full_container)
            full_container = None
            # Verify backups succeed in a read-only container even when /tmp is smaller than archive.db.
            tiny_tmp_container = f"scrobbl-tinytmp-{port}"
            full_container = tiny_tmp_container
            docker("run", "-d", "--name", tiny_tmp_container, "--read-only",
                   "--volume", f"{data}:/data", "--tmpfs", "/tmp:rw,size=64k,mode=1777",
                   "--publish", f"127.0.0.1:{port}:3210", "--env", f"SCROBBL_EXTERNAL_ORIGIN={origin}", args.image)
            ready()
            csrf = request("/api/login", {"username":"owner","password": restored_password})["csrf"]
            tiny_backup_id = request("/api/v1/recovery", {"kind": "backup"})["id"]
            wait_asset(tiny_backup_id)
            assert not unexpected_diff_entries(docker("diff", tiny_tmp_container, capture=True).splitlines())
            docker("stop", tiny_tmp_container)
            docker("rm", tiny_tmp_container)
            full_container = None
            stack("up", "-d", "--pull", "never")
            ready()
            assert hashlib.sha256(download(backup_id)).hexdigest() == package_hash
            # Owner controls affect only this application: restart preserves access/data,
            # while a clean stop remains stopped under the supplied restart policy.
            original_boot = request("/api/v1/application")["boot_id"]
            original_totals = request("/api/dashboard?period=all")["totals"]
            request("/api/v1/application", {"action": "restart", "confirmed": True})
            for _ in range(90):
                try:
                    if request("/api/v1/application")["boot_id"] != original_boot:
                        break
                except (OSError, urllib.error.URLError):
                    pass
                time.sleep(1)
            else:
                raise RuntimeError("Application restart did not finish")
            assert request("/api/dashboard?period=all")["totals"] == original_totals
            container_id = stack("ps", "-q", "scrobbl", capture=True)
            assert docker("inspect", "--format", "{{.HostConfig.RestartPolicy.Name}}", container_id, capture=True) == "on-failure"
            request("/api/v1/application", {"action": "stop", "confirmed": True})
            for _ in range(60):
                if docker("inspect", "--format", "{{.State.Running}}", container_id, capture=True) == "false":
                    break
                time.sleep(1)
            else:
                raise RuntimeError("Application stop did not stop its container")
            time.sleep(2)
            assert docker("inspect", "--format", "{{.State.Running}} {{.State.ExitCode}}", container_id, capture=True) == "false 0"
            stack("start", "scrobbl")
            ready()
            stack("stop")
            print("Docker smoke passed: import, persistence, AI /data model layout with read-only rootfs, portable backup/export, isolated verification, uploaded restore, fresh owner access, pause/resume, actual disk-full refusal, retained copies, source notices and SIGTERM")
        finally:
            if full_container:
                subprocess.run(["docker", "rm", "--force", full_container], check=False)
            stack("logs", "--no-color")
            stack("down")
            # Return the disposable mount to the runner's identity for automatic cleanup.
            docker("run", "--rm", "--user", "0:0", "--entrypoint", "chown", "--volume", f"{data}:/data", args.image,
                   "-R", f"{os.getuid()}:{os.getgid()}", "/data")


if __name__ == "__main__":
    main()
