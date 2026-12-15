# 飞牛部署包维护

用户安装见 [飞牛部署指南](../../FNOS_GUIDE.md)。以下命令仅在打包机的 `local-archive/` 目录执行，使用 Node 24、pnpm 11、Python 3.11+。生成完整镜像时需要 Linux Docker。

## 更新和打包

1. 同时更新 package.json 的 version、releaseVersion 和 docker-compose.yml 的本地标签。Playwright 的版本应与 Dockerfile 固定的镜像版本和摘要一致。升级依赖后，重新检查是否引入本机二进制文件。
2. 在干净的源码目录生成浏览器组件、离线指南和在线包。在线包对应用代码使用白名单，重新安装锁定的生产依赖，排除开发机 pnpm 链接和路径文件，在 NAS 上直接只读挂载。可加 `--offline` 使用本地 pnpm 缓存。
3. 生成离线镜像，在独立测试机加载并验证。默认 Compose 禁止远程拉取本地标签。镜像由打包机提供，未配置外部发布。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm build:guides
pnpm test
python3 deploy/fnos/package.py ../packages
version=$(node -p "require('./package.json').version")
docker build --platform linux/amd64 -f deploy/fnos/Dockerfile -t "wx2md-local:$version" .
archive="../packages/wx2md-local-$version-amd64.tar"
docker save -o "$archive" "wx2md-local:$version"
python3 deploy/fnos/package.py ../packages --image-tar "$archive"
```

## 验证

在 Linux x86-64 的全新检出目录中使用 `bash deploy/fnos/smoke.sh` 测试从源码构建。若要验证预先交付的镜像，执行 `WX2MD_TEST_IMAGE_TAR=/path/to/image.tar bash deploy/fnos/smoke.sh`。脚本使用空的任务目录和模拟文章，测试沙箱、管理套接字、完整文件输出以及容器重建。测试完成后在该测试目录执行 `docker compose down`。不得在生产数据目录运行。

首次 v1.5.1.p 离线交付包在没有 Docker 引擎的机器上组装，使用 Docker save 和 OCI 双格式索引。保留微软镜像直到安装 Chromium 的五个原始文件系统层，省去之后的 Firefox 和 WebKit 层，附加经过独立加载检查的应用层。上面的常规 Docker 构建使用完整官方镜像，包含另两款浏览器，占用空间较多。两种方式的应用均使用 Chromium。
