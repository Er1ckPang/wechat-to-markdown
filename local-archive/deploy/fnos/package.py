"""Package a clean fnOS deployment. Run after pnpm build, from any directory."""
import argparse
import json
from pathlib import Path
import shutil
import tarfile
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
DEPLOY = ROOT / "deploy/fnos"
PKG = json.loads((ROOT / "package.json").read_bytes())
VERSION = PKG["version"]
BROWSER = PKG["dependencies"]["playwright"]
IMAGE = f"wx2md-local:{VERSION}"
BASE = next(line.split()[1] for line in (DEPLOY / "Dockerfile").read_text().splitlines() if line.startswith("FROM "))
if not BASE.startswith(f"mcr.microsoft.com/playwright:v{BROWSER}-noble@sha256:"):
    raise ValueError("Playwright and the base image must match")


def copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    if source.is_dir():
        shutil.copytree(source, target)
    else:
        shutil.copyfile(source, target)


def stage_runtime(app, offline=False):
    """Use the lockfile and JS-only production modules. Never copy a development node_modules."""
    app.mkdir(parents=True)
    for name in ("package.json", "pnpm-lock.yaml", "vendor/pngjs", "vendor/singlefile.js",
                 "vendor/marked.mjs", "vendor/MARKED-LICENSE.md",
                 "src", "public", "scripts/doctor.mjs", "scripts/runtime.mjs",
                 "LICENSE", "licenses", "THIRD_PARTY_NOTICES.txt", "deploy/fnos/health.mjs",
                 "deploy/fnos/PLAYWRIGHT-LICENSE.txt", "deploy/fnos/seccomp.json"):
        copy(ROOT / name, app / name)
    args = [shutil.which("pnpm") or "pnpm", "install", "--prod", "--ignore-scripts",
            "--frozen-lockfile", "--config.node-linker=hoisted"]
    subprocess.run(args + (["--offline"] if offline else []), cwd=app, check=True)
    modules = app / "node_modules"
    for path in modules.iterdir():
        if path.name.startswith("."):
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink()
    for file in app.rglob("*"):
        if (file.is_symlink() or getattr(file, "is_junction", lambda: False)()
                or file.suffix.lower() in (".node", ".exe", ".dll", ".sqlite", ".log")
                or file.name in (".env", ".npmrc", "api-token.txt", "config.json") and "node_modules" not in file.parts):
            raise ValueError(f"Unexpected file in JS runtime: {file}")
    actual = json.loads((modules / "playwright-core/package.json").read_bytes())["version"]
    if actual != BROWSER:
        raise ValueError(f"Unexpected playwright-core {actual}")
    subprocess.run(["node", "--no-warnings", "--input-type=module", "-e",
                    "import './src/archive.mjs'; import './src/feishu.mjs'; import './src/store.mjs'; import './src/tools.mjs'"],
                   cwd=app, check=True)
    # Docker can bind these paths below the read-only /app mount.
    for name in ("archives", "data", "logs"):
        (app / name).mkdir()


def compose(online):
    template = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    original = f"    image: {IMAGE}\n    pull_policy: never\n"
    if original not in template or "build:" in template:
        raise ValueError("Check the offline image tag and pull policy")
    if not online:
        return template
    template = template.replace('    environment:\n      WX2MD_LAN: "1"\n', '')
    runtime = f"""    image: {BASE}
    working_dir: /app
    command: ["node", "--no-warnings", "src/server.mjs"]
    environment:
      WX2MD_NAS: "1"
      WX2MD_LAN: "1"
      WX2MD_PORT: "17881"
      WX2MD_BROWSER: chromium
      PLAYWRIGHT_BROWSERS_PATH: /ms-playwright
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1"
      HOME: /tmp
      TZ: Asia/Shanghai
    healthcheck:
      test: ["CMD", "node", "deploy/fnos/health.mjs"]
      interval: 20s
      timeout: 4s
      start_period: 15s
      retries: 3
"""
    return template.replace(original, runtime).replace("    volumes:\n", """    volumes:
      - type: bind
        source: ./app
        target: /app
        read_only: true
        bind:
          create_host_path: false
""")


def create_zip(out, app, image_tar=None, slim=False):
    online = image_tar is None
    name = f"wx2md-fnos-v{PKG['releaseVersion']}-" + ("online" if online else "slim-amd64" if slim else "amd64")
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        root = Path(tmp) / name
        root.mkdir()
        for file in ("deploy/fnos/PLAYWRIGHT-LICENSE.txt", "deploy/fnos/seccomp.json",
                     "public", "FNOS_GUIDE.md", "NAS_BROWSER_GUIDE.md", "UPDATE_GUIDE.md", "LICENSE", "THIRD_PARTY_NOTICES.txt", "licenses"):
            copy(ROOT / file, root / file)
        for file in ("prepare.sh", "check.sh"):
            (root / file).write_text((DEPLOY / file).read_text(encoding="utf8"), encoding="utf8", newline="\n")
        service = compose(online).replace(IMAGE, IMAGE+"-slim") if slim else compose(online)
        (root / "docker-compose.yml").write_text(service, encoding="utf8", newline="\n")
        private = service.replace('      WX2MD_LAN: "1"', '      WX2MD_LAN: "0"').replace(
            '    ports:\n      - "${WX2MD_BIND_IP:-0.0.0.0}:17881:17881"\n', '')
        if 'ports:' in private or 'WX2MD_LAN: "0"' not in private:
            raise ValueError("Verify SSH-only Compose")
        (root / "compose-ssh.yml").write_text(private, encoding="utf8", newline="\n")
        mode = "在线版，保留 app 文件夹，只拉取微软官方镜像。" if online else (
            "Intel / AMD 离线版，请先导入 " + image_tar.name + "。")
        (root / "先读我.txt").write_text(
            mode + "\n请打开 public/fnos-guide.html，新安装按第 2 节操作，旧版请看开头的原地升级。\n默认容器名 wx2md-nas。可信内网访问 http://NAS内网IPv4:17881/，一次性设置码见 data/admin-setup.txt。\nHTTP 未加密，切勿映射到公网。仅用 SSH 时选 compose-ssh.yml，两个配置只启一个。\n"
            "请勿将飞书 App Secret 写进 Compose。请勿同时运行两份接收同一飞书应用消息的服务。\n",
            encoding="utf-8-sig")
        result = out / (name + ".zip")
        with zipfile.ZipFile(result, "x", zipfile.ZIP_DEFLATED, compresslevel=6 if slim else 2) as z:
            for f in sorted(root.rglob("*")):
                z.write(f, f.relative_to(root.parent).as_posix())
            if online:
                for f in [app, *sorted(app.rglob("*"))]:
                    z.write(f, name + "/app/" + f.relative_to(app).as_posix() if f != app else name + "/app")
            else:
                z.write(image_tar, name + "/" + image_tar.name)
    print(result, flush=True)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--offline", action="store_true", help="Use only cached pnpm packages")
    parser.add_argument("--image-tar", type=Path, help="docker save archive for linux/amd64")
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    if args.image_tar is None:
        with tempfile.TemporaryDirectory(dir=args.output) as tmp:
            runtime = Path(tmp) / "app"
            stage_runtime(runtime, args.offline)
            create_zip(args.output, runtime)
    else:
        with tarfile.open(args.image_tar) as tar:
            manifests = json.load(tar.extractfile("manifest.json"))
            if len(manifests) != 1 or IMAGE not in manifests[0]["RepoTags"]:
                raise ValueError("Expected a single local image named " + IMAGE)
            config = json.load(tar.extractfile(manifests[0]["Config"]))
            if (config.get("os"), config.get("architecture")) != ("linux", "amd64"):
                raise ValueError("Expected linux/amd64")
        create_zip(args.output, None, args.image_tar)
