# Agnes-Image-Proxy

可自托管的 Agnes 图像代理，提供 OpenAI 兼容的生图与编辑接口，以及管理账号、密钥、图库和请求日志的 Web 控制台。

代理从 Agnes 账号池选择可用账号，并在可重试的失败后尝试其他账号。第三方客户端只需代理签发的生图密钥，无需持有上游密钥。本项目只代理图像接口，不提供聊天或文本生成服务。

**发布状态：** `main` 分支发布 [`linux/amd64` 容器镜像](https://github.com/NooAcc/Agnes-Image-Proxy/pkgs/container/agnes-image-proxy)，`latest` 随主分支更新，不是固定版本。容器运行 `agnes-proxy` 命令；`agnes-console` 是随服务打包的私有前端包，不单独发布。

## 目录

- [安全](#安全)
- [安装](#安装)
- [用法](#用法)
- [配置](#配置)
- [API](#api)
- [贡献](#贡献)
- [许可证](#许可证)

## 安全

- `PROXY_API_KEY` 是管理员密钥。使用高强度随机值，不要提交到 Git，也不要交给普通客户端；在控制台为每个客户端签发可单独撤销的生图密钥。
- 公网部署时，通过 HTTPS 反向代理提供服务，不直接暴露应用的 HTTP 端口。
- 在有效期内，持有完整签名图片链接的人无需登录即可读取原图。请勿公开包含私密图片的链接。

## 安装

### 依赖

- 能运行 `linux/amd64` 容器的 [Docker 和 Compose](https://docs.docker.com/compose/install/)，以及用于执行示例的 Bash 和 `curl`。
- 一个专用于本服务的 [Turso 数据库](https://docs.turso.tech/cli/db/create)、数据库 URL 和具备读写权限的 [数据库令牌](https://docs.turso.tech/cli/db/tokens/create)。即使选择本地图片存储，也需要 Turso 保存应用数据。
- 至少一个 [Agnes 开发者平台](https://platform.agnes-ai.com/) 签发且可调用图像模型的 API 密钥。

### 启动服务

下载仓库提供的 [Compose 配置](compose.yaml) 到部署目录：

```bash
mkdir agnes-image-proxy
cd agnes-image-proxy
curl --fail --silent --show-error --location \
  --output compose.yaml \
  https://raw.githubusercontent.com/NooAcc/Agnes-Image-Proxy/main/compose.yaml
```

编辑 `compose.yaml`，将 `PROXY_API_KEY`、`TURSO_DATABASE_URL` 和 `TURSO_AUTH_TOKEN` 的占位值替换为实际值。在部署主机上访问时，将 `ports` 下的 `"8000:8000"` 改为 `"127.0.0.1:8000:8000"`，避免监听所有宿主机网卡。然后启动服务并检查数据库连接：

```bash
docker compose up -d
curl --fail --show-error 'http://127.0.0.1:8000/health?deep=1'
```

健康检查成功时返回 `{"status":"ok"}`。如果容器未就绪，运行 `docker compose logs agnes-proxy` 查看启动日志。

## 用法

### 首次设置

1. 在部署主机打开 `http://127.0.0.1:8000/admin`，用 `PROXY_API_KEY` 登录。
2. 选择原图存储方式。**初始化后不能切换。** 推荐先用本地存储，Compose 会将原图所在的 `/data` 挂载到宿主机的 `./data`。如选用 [CloudFlare ImgBed](https://github.com/MarSeventh/CloudFlare-ImgBed)，填写公网 HTTPS 站点地址（不带路径）和有 `upload`、`delete` 权限的 Token。
3. 在「账号」中添加一个 Agnes API 密钥，然后在「生图」页面生成一张图片。结果可在「图库」中查看，调用详情可在「日志」中查找。

### 接入客户端

在控制台的「API 密钥」中创建并复制一把生图密钥。客户端的 API Base URL 填写 `http://127.0.0.1:8000/v1`；远程客户端应使用部署的 HTTPS 域名，而不是回环地址。

在 Bash 中运行以下命令，并在提示时粘贴刚创建的密钥：

```bash
read -r -s -p '生图 API 密钥: ' AGNES_API_KEY
printf '\n'
curl --fail-with-body --silent --show-error \
  'http://127.0.0.1:8000/v1/images/generations' \
  --header "Authorization: Bearer ${AGNES_API_KEY}" \
  --header 'Content-Type: application/json' \
  --data '{"model":"agnes-image-2.5-flash","prompt":"A watercolor painting of a lighthouse","size":"1K","response_format":"url"}'
unset AGNES_API_KEY
```

从返回的 JSON 中读取 `data[0].url`，在有效期内打开或下载图片。

### 命令行（CLI）

如果只想体验控制台，不必申请 Turso 或 Agnes 密钥。在源码根目录使用 [Node.js 24](https://nodejs.org/) 和 [Go 1.26.1 或更高版本](https://go.dev/dl/) 启动本地预览：

```bash
node frontend/scripts/build.mjs
go run ./cmd/agnes-proxy preview
```

打开终端显示的地址（默认 `http://127.0.0.1:8001/admin`），用终端显示的密钥登录。预览使用模拟上游和临时数据，退出后不保留修改。运行 `go run ./cmd/agnes-proxy preview --help` 查看预览选项。

## 配置

- **进程环境变量：** 参见 [`.env.example`](.env.example)；仓库的 `compose.yaml` 通过 `environment` 字段传值，不会自动把 `.env` 中的同名变量传入容器。自定义部署也要保留可写的 `DATA_DIR`，即使原图保存在 ImgBed。
- **反向代理：** 在 `environment` 中设置 `PUBLIC_ORIGIN` 为外部 HTTPS 访问地址，例如 `https://agnes.example.com`，不加 `/v1` 或 `/admin`。如果签名图片需要使用另一个域名，可在控制台「设置」中单独配置图片的公开访问地址；该域名也必须能访问本服务的图片路由。
- **备份：** 备份 Turso 数据库，以及 `./data` 中的文件或 ImgBed 中的原图。只备份数据库不能恢复原图。

## API

本项目兼容 OpenAI 的图像接口路径和基本请求格式，不代表支持所有 OpenAI 图像参数。需要查阅精确的请求校验规则时，参见 [请求解析](internal/images/parse.go)和 [multipart 解析](internal/images/multipart.go)。

| 方法与路径 | 用途 | 鉴权 |
| --- | --- | --- |
| `GET /health` | 检查服务存活；`?deep=1` 额外检查数据库 | 无 |
| `GET /v1/models` | 列出默认模型 `agnes-image-2.5-flash` 和 `agnes-image-2.1-flash`；不探测上游账号 | 无 |
| `POST /v1/images/generations` | 根据提示词生图，可附加参考图 | Bearer 生图密钥 |
| `POST /v1/images/edits` | 根据提示词和参考图编辑图片 | Bearer 生图密钥 |
| `GET /v1/images/content/{id}` | 下载代理返回的原图 | 完整的签名 URL |

- **输入：** 两个 `POST` 接口都接受 JSON 和 `multipart/form-data`，须提供 `model` 和 `prompt`。参考图可用 JSON `image` 字段传入 HTTPS 链接或 Base64 Data URL，也可用同名 multipart 字段上传文件。支持 PNG、JPEG、WebP，最多 16 张；整个请求体不超过 32 MiB。
- **尺寸：** 推荐用 `size`（`1K`、`2K`、`3K`、`4K`）搭配 `ratio`（如 `16:9`）。传入 `1536x1024` 等宽高时，代理将其换算为上游档位和比例，不保证输出精确像素。`size: "auto"` 有参考图时以第一张为准，无参考图时使用默认档位。
- **输出：** `response_format` 默认为 `url`，图片链接默认有效 24 小时；设为 `b64_json` 则从 `data[].b64_json` 读取 Base64 图片。请求多张图时，部分成功仍可能返回 HTTP 200。检查 `X-Agnes-Warnings` 中的 `partial-success`，以及 `X-Agnes-Failed` 记录的失败子请求数。
- **限制：** 不支持流式输出、遮罩（`mask`）或文件 ID（`file_id`）。排查请求时，可在控制台「日志」中用 `X-Request-ID` 搜索已加载的记录。

## 贡献

问题、故障报告和功能建议请提交到 [GitHub Issues](https://github.com/NooAcc/Agnes-Image-Proxy/issues)。维护联系：[NooAcc](https://github.com/NooAcc)。

欢迎提交 [Pull Request](https://github.com/NooAcc/Agnes-Image-Proxy/pulls)。请说明改动目的和验证结果；提交故障复现步骤时，请移除密钥、签名图片链接及其他敏感信息。使用「命令行」一节的工具版本，在仓库根目录执行：

```bash
node frontend/scripts/build.mjs
npm --prefix frontend test
go test ./...
```

## 许可证

[MIT](LICENSE) © 2026 NooAcc。
