"""Reduce an exported linux/amd64 Playwright Noble filesystem to a headless Node runtime."""

from pathlib import Path
from collections import Counter
import copy, posixpath, tarfile
from elftools.elf.elffile import ELFFile

layers = [tarfile.open("rootfs.tar")]
files = {}
for t in layers:
    for m in t:
        n = m.name.removeprefix("./").rstrip("/")
        if n in ("", "."):
            continue
        if "/.wh." in n or n.startswith(".wh."):
            prefix = posixpath.join(posixpath.dirname(n), posixpath.basename(n)[4:])
            for key in list(files):
                if key == prefix or key.startswith(prefix + "/"):
                    del files[key]
        else:
            files[n] = (t, m)


def norm(n):
    return posixpath.normpath("/" + n).lstrip("/")


def alias(n):
    n = norm(n)
    if n.split("/")[0] in ("lib", "lib64", "bin", "sbin") and "/" in n:
        n = "usr/" + n
    return n


def read(n):
    t, m = files[n]
    return t.extractfile(m)


def target(n):
    m = files[n][1]
    if m.issym():
        return alias(posixpath.join(posixpath.dirname(n), m.linkname))
    if m.islnk():
        return alias(m.linkname)


lib = "usr/lib/x86_64-linux-gnu/"
shell = "ms-playwright/chromium_headless_shell-1243/"
binpath = shell + "chrome-headless-shell-linux64/"
roots = set()
# Core OS components and licenses, shared data for TLS, name resolution, timezones and fontconfig.
trees = (
    "etc/ssl/",
    "etc/fonts/",
    "etc/alternatives/fonts-",
    "etc/ca-certificates/",
    "etc/X11/",
    "etc/ld.so.conf.d/",
    "usr/share/ca-certificates/",
    "usr/share/fontconfig/",
    "usr/share/fonts/",
    "usr/share/zoneinfo/",
    "usr/share/X11/",
    "usr/share/alsa/",
    "usr/share/glib-2.0/schemas/",
    "usr/share/libdrm/",
    "usr/lib/locale/",
    "usr/lib64/",
    "var/cache/fontconfig/",
    "usr/share/common-licenses/",
    "usr/share/doc/nodejs/",
    "usr/share/doc/fonts-",
    "usr/share/doc/xfonts-",
    "usr/share/doc/ca-certificates/",
    "etc/alternatives/awk",
    "etc/alternatives/nawk",
    "etc/alternatives/pager",
    "etc/alternatives/which",
    "usr/lib/os-release",
    "usr/share/distro-info/",
    "usr/lib/x86_64-linux-gnu/gconv/",
    "usr/lib/x86_64-linux-gnu/gio/modules/",
    "usr/lib/x86_64-linux-gnu/alsa-lib/",
    shell,
    "ms-playwright/ffmpeg-",
    "ms-playwright/.docker-info",
    "ms-playwright/.links/",
)
programs = set(
    "node sh bash dash env id cat ls ps echo date head tail grep sed sort cut uname whoami rm mkdir chmod chown touch readlink stat ldd fc-list fc-match fc-cache sleep kill timeout dirname basename find env mktemp printf true false pwd ln tr wc mount setpriv unshare xargs cp mv".split()
)
fixed = set(
    "bin lib lib64 sbin dev home home/pwuser run mnt opt proc root srv sys tmp var var/cache var/lib var/log var/tmp usr/sbin/ldconfig etc/passwd etc/group etc/nsswitch.conf etc/hosts etc/resolv.conf etc/gai.conf etc/host.conf etc/hostname etc/ld.so.conf etc/ld.so.cache etc/os-release etc/lsb-release etc/ca-certificates.conf etc/localtime etc/timezone etc/services etc/protocols etc/debian_version etc/ssl etc/pki etc/default/locale etc/mime.types etc/machine-id".split()
)
# Chromium dynamically opens some libraries. Do not rely on DT_NEEDED alone.
dynamic = (
    "libnss",
    "libsoftokn",
    "libfreebl",
    "libnspr",
    "libplds",
    "libplc",
    "libsmime",
    "libssl",
    "libcrypto",
    "libresolv",
    "libgcc_s",
    "libstdc++",
    "libgcc_s",
    "libz.so",
    "libnsl",
    "libutil.so",
    "libanl.so",
    "libudev",
    "libgmodule",
    "libfontconfig",
    "libfreetype",
    "libharfbuzz",
    "libfribidi",
    "libpango",
    "libcairo",
    "libX11",
    "libXau",
    "libXdmcp",
    "libXfixes",
    "libXrandr",
    "libXrender",
    "libXi.",
    "libXkb",
    "libXext",
    "libvulkan",
    "libcurl",
    "libxkbcommon",
    "libcups",
    "libdrm",
    "libgbm",
    "libasound",
    "libatspi",
    "libatk",
    "libglib",
    "libdbus",
    "libjpeg",
    "libpng",
    "libudev",
    "libuuid",
    "libexpat",
    "libgio-",
    "libgobject",
    "libwayland-client",
    "libwayland-server",
    "libseccomp",
    "libcap.so",
    "libsqlite3",
)
for n, (t, m) in files.items():
    if n in fixed or n.startswith(trees) or n.startswith("usr/bin/") and n[8:] in programs:
        roots.add(n)
    if n.startswith(lib) and n[len(lib) :].startswith(dynamic):
        roots.add(n)
    if n.startswith("usr/share/doc/") and n.endswith("/copyright"):
        roots.add(n)
required = set()
checked = set()


def include(n):
    if n in required or n not in files:
        return
    required.add(n)
    include(posixpath.dirname(n))
    link = target(n)
    if link:
        include(link)
        return
    m = files[n][1]
    if not m.isfile() or m.size < 64:
        return
    f = read(n)
    if f.read(4) != b"\x7fELF":
        return
    f.seek(0)
    elf = ELFFile(f)
    checked.add(n)
    if elf["e_machine"] != "EM_X86_64":
        raise ValueError(n)
    for segment in elf.iter_segments():
        if segment["p_type"] == "PT_INTERP":
            interpreter = alias(segment.get_interp_name())
            assert interpreter in files, interpreter
            include(interpreter)
        if segment["p_type"] != "PT_DYNAMIC":
            continue
        for tag in segment.iter_tags("DT_NEEDED"):
            name = tag.needed
            for directory in (
                posixpath.dirname(n) + "/",
                lib,
                lib + "libproxy/",
                "usr/lib/",
                "usr/lib64/",
                binpath,
            ):
                if directory + name in files:
                    include(directory + name)
                    break
            else:
                raise ValueError(f"Missing dependency of {n}: {name}")


for n in sorted(roots):
    include(n)
for n in [
    "usr/bin/node",
    "usr/bin/sh",
    binpath + "chrome-headless-shell",
    binpath + "icudtl.dat",
    "etc/ssl/certs/ca-certificates.crt",
    "usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "usr/share/fonts/truetype/noto/NotoColorEmoji.ttf",
    "etc/fonts/fonts.conf",
    "usr/share/zoneinfo/Asia/Shanghai",
    lib + "libsoftokn3.so",
]:
    assert n in required, n
assert not any(
    n.startswith(("ms-playwright/chromium-1243/", "app/data/", "app/archives/", "app/logs/", "app/.env"))
    for n in required
)
print("ELF closure:", len(checked), "objects;", len(required), "paths", flush=True)
sizes = Counter()
for n in required:
    k = "/".join(n.split("/")[:3]) if n.startswith("usr/") else n.split("/")[0]
    sizes[k] += files[n][1].size
print([(k, round(s / 1048576, 1)) for k, s in sizes.most_common(14)], flush=True)
links = [(n, target(n)) for n in required if target(n) and target(n) not in required]
print("links to check", len(links), sorted(links)[:6], flush=True)


def write_layer(path, selected):
    with tarfile.open(path, "w", format=tarfile.PAX_FORMAT) as tar:
        for n in sorted(selected, key=lambda x: (files[x][1].islnk(), x)):
            t, m = files[n]
            m = copy.copy(m)
            m.name = n
            if m.islnk():
                m.linkname = target(n)
            m.pax_headers = {
                k: v
                for k, v in m.pax_headers.items()
                if k not in ("mtime", "ctime", "atime", "path", "linkpath")
            }
            tar.addfile(m, t.extractfile(m) if m.isfile() else None)
    print("wrote", path, Path(path).stat().st_size, flush=True)


write_layer("system.tar", [x for x in required if not x.startswith("app/") and x != "app"])

for t in layers:
    t.close()
