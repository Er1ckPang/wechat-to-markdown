"""Reproducible two-layer amd64 Docker/OCI archive. Python 3.11+."""

import argparse, os, shutil, subprocess, sys, tempfile
from package import stage_runtime, create_zip, ROOT, DEPLOY, PKG, BASE, VERSION, BROWSER
import json, io, tarfile, hashlib, zipfile
from pathlib import Path


def enc(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode()


def hexdigest(f):
    with f.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def desc(kind, src):
    if isinstance(src, Path):
        h, size = hexdigest(src), src.stat().st_size
    else:
        h, size = hashlib.sha256(src).hexdigest(), len(src)
    return {"mediaType": "application/vnd.oci.image." + kind, "size": size, "digest": "sha256:" + h}


def blob(d):
    return "blobs/sha256/" + d["digest"][7:]


def write(tar, name, src):
    info = tarfile.TarInfo(name)
    info.mode = 0o644
    info.mtime = 0
    if isinstance(src, Path):
        info.size = src.stat().st_size
        with src.open("rb") as fp:
            tar.addfile(info, fp)
    else:
        info.size = len(src)
        tar.addfile(info, io.BytesIO(src))


SYSTEM_SHA = "dba6243e2c075e6a5f7406414b9b4c298123134854947d4edb9d155a52a13084"
BASE_NAME = "wx2md-fnos-v1.6.1.p-slim-amd64.zip"


def system_layer(base, work, offline):
    system = work / "system.tar"
    if BROWSER != "1.63.0":
        raise ValueError("Update Chromium revision, verified runtime digest and reduce.py together")
    if base.is_file():
        # Reuse only the pinned runtime blob. The old app is never copied.
        with zipfile.ZipFile(base) as z:
            member = next(n for n in z.namelist() if n.endswith("-amd64.tar"))
            with z.open(member) as src, tarfile.open(fileobj=src, mode="r|") as old:
                for m in old:
                    if m.name == "blobs/sha256/" + SYSTEM_SHA and m.size == 613242880:
                        with system.open("wb") as out:
                            shutil.copyfileobj(old.extractfile(m), out, 1024 * 1024)
                        break
        if not system.exists() or hexdigest(system) != SYSTEM_SHA:
            raise ValueError("Incorrect runtime layer")
        return system
    if offline:
        raise SystemExit("Missing verified slim ZIP for offline build: " + str(base))
    if not shutil.which("docker"):
        raise SystemExit("Install Docker or pass --base <1.6.1.p-slim-amd64.zip>")
    deps = work / "python-libs"
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "--target", str(deps), "--no-deps", "pyelftools==0.32"],
        check=True,
    )
    subprocess.run(["docker", "pull", "--platform=linux/amd64", BASE], check=True)
    cid = subprocess.check_output(
        ["docker", "create", "--platform=linux/amd64", BASE, "true"], text=True
    ).strip()
    try:
        subprocess.run(["docker", "export", "-o", str(work / "rootfs.tar"), cid], check=True)
    finally:
        subprocess.run(["docker", "rm", "-v", cid], check=True)
    subprocess.run(
        [sys.executable, str(DEPLOY / "reduce.py")],
        cwd=work,
        env={**os.environ, "PYTHONPATH": str(deps)},
        check=True,
    )
    return system


def build_image(app, system, work):
    application = work / "app.tar"
    with tarfile.open(application, "w", format=tarfile.PAX_FORMAT) as tar:
        for f in [app, *sorted(app.rglob("*"))]:
            n = f.relative_to(app.parent).as_posix()
            if "/node_modules/" in n and n.endswith((".d.ts", ".js.map", ".tsbuildinfo")):
                continue
            entry = tarfile.TarInfo(n)
            entry.mode = 0o755 if f.is_dir() else 0o644
            if f.is_dir():
                entry.type = tarfile.DIRTYPE
                tar.addfile(entry)
            else:
                entry.size = f.stat().st_size
                with f.open("rb") as data:
                    tar.addfile(entry, data)
    version = VERSION + "-slim"
    image = "wx2md-local:" + version
    archive = work / ("wx2md-local-" + version + "-amd64.tar")
    created = "2026-12-20T00:00:00Z"
    cfg = {
        "os": "linux",
        "architecture": "amd64",
        "rootfs": {"type": "layers"},
        "config": {
            "Env": [
                "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                "LANG=C.UTF-8",
                "LC_ALL=C.UTF-8",
                "PLAYWRIGHT_BROWSERS_PATH=/ms-playwright",
                "WX2MD_NAS=1",
                "WX2MD_PORT=17881",
                "WX2MD_BROWSER=chromium",
                "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1",
                "HOME=/tmp",
                "TZ=Asia/Shanghai",
            ],
            "Cmd": ["node", "--no-warnings", "src/server.mjs"],
            "User": "pwuser",
            "WorkingDir": "/app",
            "Healthcheck": {
                "Test": ["CMD", "node", "deploy/fnos/health.mjs"],
                "Interval": 20000000000,
                "Timeout": 4000000000,
                "StartPeriod": 15000000000,
                "Retries": 3,
            },
        },
    }
    layers = [system, application]
    descs = [desc("layer.v1.tar", f) for f in layers]
    cfg["created"] = created
    cfg["rootfs"]["diff_ids"] = [d["digest"] for d in descs]
    cfg["config"]["Labels"] = {
        "org.opencontainers.image.title": "wx2md Local - fnOS slim",
        "org.opencontainers.image.version": version,
        "org.opencontainers.image.description": "Linux amd64 | Chromium Headless Shell 1243 | Node 24",
    }
    cfg["history"] = [
        {"created": created, "created_by": line}
        for line in [
            "COPY Ubuntu runtime, Node, fonts and Chromium Headless Shell /",
            "COPY wx2md and production dependencies /app",
        ]
    ]
    config = enc(cfg)
    manifest = enc(
        {
            "schemaVersion": 2,
            "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "config": desc("config.v1+json", config),
            "layers": descs,
        }
    )
    index = enc(
        {
            "schemaVersion": 2,
            "mediaType": "application/vnd.oci.image.index.v1+json",
            "manifests": [
                {
                    **desc("manifest.v1+json", manifest),
                    "platform": {"os": "linux", "architecture": "amd64"},
                    "annotations": {
                        "io.containerd.image.name": "docker.io/library/" + image,
                        "org.opencontainers.image.ref.name": version,
                    },
                }
            ],
        }
    )
    legacy = enc(
        [
            {
                "Config": blob(desc("config.v1+json", config)),
                "RepoTags": [image],
                "Layers": [blob(d) for d in descs],
            }
        ]
    )
    with tarfile.open(archive, "w", format=tarfile.USTAR_FORMAT) as t:
        for n, data in [
            ("manifest.json", legacy),
            ("oci-layout", enc({"imageLayoutVersion": "1.0.0"})),
            ("index.json", index),
            (blob(desc("manifest.v1+json", manifest)), manifest),
            (blob(desc("config.v1+json", config)), config),
        ]:
            write(t, n, data)
        for d, f in zip(descs, layers):
            write(t, blob(d), f)

    return archive


def release_zip(folder, out):
    dest = out / (folder.name + ".zip")
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for file in sorted(folder.rglob("*")):
            if file.is_file():
                info = zipfile.ZipInfo(file.relative_to(folder.parent).as_posix())
                info.create_system = 3
                info.external_attr = (0o100755 if file.suffix in [".command", ".sh"] else 0o100644) << 16
                info.compress_type = zipfile.ZIP_DEFLATED
                z.writestr(info, file.read_bytes())
    print(dest, dest.stat().st_size, hexdigest(dest), flush=True)


def transfer_file(src, dest):
    dest.parent.mkdir(exist_ok=True, parents=True)
    if (
        src.suffix in (".sh", ".command", ".mjs", ".js", ".html", ".md", ".css", ".yaml", ".txt", ".json")
        and "node_modules" not in src.parts
    ):
        dest.write_bytes(src.read_bytes().replace(b"\r\n", b"\n"))
    else:
        shutil.copyfile(src, dest)


def client_packages(app, work, out):
    desktop = work / ("wx2md-desktop-v" + PKG["releaseVersion"])
    update = work / ("wx2md-update-v" + PKG["releaseVersion"])
    desktop.mkdir()
    update.mkdir()
    payload = update / "payload"
    code = ("src/", "public/", "scripts/", "licenses/")
    extra = (
        "README.md",
        "README.txt",
        "CHANGELOG.txt",
        "THIRD_PARTY_NOTICES.txt",
        "package.json",
        "pnpm-lock.yaml",
    )
    for file in sorted(app.rglob("*")):
        if not file.is_file():
            continue
        name = file.relative_to(app).as_posix()
        transfer_file(file, desktop / name)
        if (
            name.startswith(code)
            or name in extra
            or (
                name.startswith("node_modules/")
                and name.split("/")[1] in ("jsqr", "yazl", "yauzl", "pend", "buffer-crc32")
            )
        ):
            transfer_file(file, payload / name)
    for file in [
        *ROOT.glob("*_GUIDE.md"),
        *ROOT.glob("*.command"),
        *ROOT.glob("*.cmd"),
        ROOT / "launch.ps1",
        *ROOT.glob("README.*"),
        ROOT / "CHANGELOG.txt",
        *ROOT.glob("scripts/*.mjs"),
        *ROOT.glob("scripts/*.sh"),
    ]:
        name = file.relative_to(ROOT).as_posix()
        if name == "scripts/preview-records.mjs":
            continue
        transfer_file(file, desktop / name)
        if name.startswith("scripts/") or name in extra or file.name.endswith("_GUIDE.md"):
            transfer_file(file, payload / name)
    transfer_file(DEPLOY / "seccomp.json", update / "seccomp.json")
    transfer_file(DEPLOY / "health.mjs", update / "health.mjs")
    for f in ("apply.mjs", "update-fnos.sh"):
        dest = update / f
        dest.write_text(
            (DEPLOY / f).read_text(encoding="utf8").replace("@VERSION@", VERSION),
            encoding="utf8",
            newline="\n",
        )
    (update / "Dockerfile.delta").write_bytes(b"ARG BASE\nFROM $BASE\nCOPY --chmod=755 payload/ /app/\nCOPY health.mjs /app/deploy/fnos/health.mjs\n")
    files = {
        f.relative_to(payload).as_posix(): hexdigest(f) for f in sorted(payload.rglob("*")) if f.is_file()
    }
    manifest = {
        "version": VERSION,
        "from": ["1.4.0-p", "1.5.0-p", "1.5.1-p", "1.6.0-p", "1.6.1-p", "1.7.0-p", "1.8.0-p"],
        "playwright": BROWSER,
        "files": files,
    }
    (update / "manifest.json").write_bytes(enc(manifest))
    transfer_file(ROOT / "UPDATE_GUIDE.md", update / "README.md")
    (update / "SHA256SUMS").write_bytes(
        "".join(
            hexdigest(f) + "  " + f.relative_to(update).as_posix() + "\n"
            for f in sorted(update.rglob("*"))
            if f.is_file()
        ).encode()
    )
    for folder in (desktop, update):
        release_zip(folder, out)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, nargs="?", default=ROOT / "dist")
    parser.add_argument("--base", type=Path, default=Path.home() / "Downloads" / BASE_NAME)
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--clients-only", action="store_true")
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        work = Path(tmp)
        app = work / "app"
        stage_runtime(app, args.offline)
        for file in app.rglob("*"):
            if (
                file.is_file()
                and "node_modules" not in file.parts
                and file.suffix in [".mjs", ".js", ".html", ".css", ".json", ".yaml"]
            ):
                file.write_bytes(file.read_bytes().replace(b"\r\n", b"\n"))
        client_packages(app, work, out)
        if args.clients_only:
            return
        image = build_image(app, system_layer(args.base, work, args.offline), work)
        result = create_zip(work, app=None, image_tar=image, slim=True)
        target = out / result.name
        os.replace(result, target)
        print(target, target.stat().st_size, hexdigest(target), flush=True)


if __name__ == "__main__":
    main()
