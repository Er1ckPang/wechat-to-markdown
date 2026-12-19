"""Prepare a private Linux Chrome for Testing directory. Never install system packages."""
import argparse
import hashlib
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile

VERSION = '153.0.8010.12'
URL = f'https://storage.googleapis.com/chrome-for-testing-public/{VERSION}/linux64/chrome-linux64.zip'
SHA256 = '8aac35011c18f6e2d10696154af89a5728ac2ddd6dc6fad24ffdf243c3fcfd5a'


def unpack(archive, destination):
    digest = hashlib.sha256()
    for chunk in iter(lambda: archive.read(1024 * 1024), b''):
        digest.update(chunk)
    if digest.hexdigest() != SHA256:
        raise ValueError('Chrome ZIP 校验失败。请使用指南中指定的 Linux x64 版本。')
    archive.seek(0)
    with tempfile.TemporaryDirectory(prefix='.wx2md-test-', dir=destination.parent) as tmp:
        with ZipFile(archive) as z:
            for item in z.infolist():
                parts = PurePosixPath(item.filename).parts
                mode = item.external_attr >> 16
                if (not parts or parts[0] != 'chrome-linux64' or '..' in parts or
                        '\\' in item.filename or ':' in item.filename or stat.S_ISLNK(mode)):
                    raise ValueError('无法识别 Chrome ZIP 中的路径。')
                out = Path(tmp).joinpath(*parts)
                if item.is_dir():
                    out.mkdir(parents=True, exist_ok=True)
                    continue
                out.parent.mkdir(parents=True, exist_ok=True)
                with z.open(item) as src, out.open('xb') as dest:
                    shutil.copyfileobj(src, dest)
                out.chmod(0o700 if mode & 0o111 or out.name in ('chrome','chrome_crashpad_handler') else 0o600)
        source = Path(tmp) / 'chrome-linux64'
        if not (source / 'chrome').is_file():
            raise ValueError('缺少 chrome 可执行文件。')
        if destination.exists() or destination.is_symlink():
            raise ValueError('目标目录已存在，请使用新的测试目录。')
        source.rename(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', type=Path, help='从电脑下载并传入 NAS 的原始 ZIP 文件')
    args = parser.parse_args()
    if not hasattr(os, 'getuid') or os.getuid() == 0:
        parser.error('请在 NAS 上以非 root 用户运行。')
    dest = Path.cwd() / 'chrome-linux64'
    if dest.exists() or dest.is_symlink():
        parser.error('当前目录已有 chrome-linux64，不会覆盖。')
    os.umask(0o077)
    if args.zip:
        with args.zip.open('rb') as f:
            unpack(f, dest)
    else:
        print(f'下载 Chrome for Testing {VERSION}，约 196 MB…', flush=True)
        with tempfile.TemporaryFile(dir=dest.parent) as archive:
            with urlopen(URL, timeout=90) as src:
                shutil.copyfileobj(src, archive, 1024 * 1024)
            archive.seek(0)
            unpack(archive, dest)
    print(f'校验通过，浏览器目录为 {dest}')


if __name__ == '__main__':
    main()
