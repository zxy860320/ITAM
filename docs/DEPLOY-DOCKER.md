# ITYW Docker Compose 部署指南（Linux 服务器）

架构：`web(nginx :80)` 静态托管前端并反代 `/api → server:8787`、`/topo-api/ → topology:8790/api/`；
`topology-svc` 存储用 **MySQL 8.0**（本地开发仍可留在 sqlite，引擎由 `TOPO_DB` 切换）；
`server(P0)` 的 JSON 配置（source/notify/采样）全部走卷挂载，镜像内不含任何凭据。

```
浏览器 → web(nginx:80)
           ├─ /api/*       → server:8787      (P0 监控)
           ├─ /topo-api/*  → topology:8790    (P1 拓扑，nginx 去前缀)
           └─ 静态文件      → /usr/share/nginx/html
topology:8790 → mysql:3306 (ityw_topology 库，六表)
server / topology → Zabbix http://10.25.6.8:8080（source.json 提供 token）
server → dbmp zCloud http://10.70.0.94:8023（source.json 的 dbmp 节）
```

## 0. 服务器前置

- Linux + Docker ≥ 24（compose v2 内置）；服务器可达 Zabbix `10.25.6.8:8080` 与 zCloud `10.70.0.94:8023`。
- 拉取代码：`git clone https://github.com/zxy860320/ITAM.git ityw && cd ityw`。

## 1. 凭据与配置（三个文件，均不入库）

```bash
cp .env.example .env                    # 改 MYSQL_ROOT_PASSWORD / MYSQL_PASSWORD
mkdir -p server/data
# Zabbix 数据源（P0 对接页也可在部署后在线改，改后写回该文件）：
cat > server/data/source.json <<'EOF'
{
  "mode": "zabbix",
  "endpoint": "http://10.25.6.8:8080/api_jsonrpc.php",
  "token": "<Zabbix API token>",
  "freq": 60,
  "dbmp": { "enabled": true, "base": "http://10.70.0.94:8023" }
}
EOF
# 告警出口（钉钉/飞书/企微/邮件）可部署后经前端“告警出口”页配置，写 server/data/notify.json
chmod 600 .env server/data/source.json
```

`topology-svc` 只读挂载同一份 `source.json` 拿 Zabbix token（`ZBX_SOURCE_CFG=/app/config/source.json`），从不写它。

## 2. 构建与启动

```bash
docker compose build            # server / topology / web / agent / open-webui 镜像
docker compose up -d            # mysql 健康后依次拉起 server、topology、web、agent
docker compose ps               # 全部 Up；mysql (healthy)
```

访问 `http://<服务器IP>/`。健康检查端点：

- `curl http://127.0.0.1/api/source`（经 nginx，P0）
- `docker compose exec topology node -e "fetch('http://127.0.0.1:8790/health').then(r=>r.json()).then(j=>console.log(j.db_kind, j.db, j.zbx_connected))"`
  —— 应输出 `mysql mysql://mysql:3306/ityw_topology true`
  （注意：topology 的 `/health` 挂在根路径；前端经 nginx 的调用全是 `/topo-api/topology/*` → `/api/topology/*`）
- `curl http://127.0.0.1/api/agent/health`（AI 助手 agent）——应输出
  `{"ok":true,"mcp":{...,"connected":true,"tools":9},"llm":{"configured":true,...}}`。
  `ok:false` 时看两段：`mcp.connected` false → server 容器到 `server:8787/mcp` 问题（同容器网络，正常不会）；
  `llm.configured` false → `.env` 里 `LLM_BASE_URL/LLM_API_KEY/LLM_MODEL` 没填。
  503 → agent 容器没起来：`docker compose logs agent`。
  **注意**：server 容器经 `AGENT_URL`（compose 默认 `http://agent:8791`）访问 agent——
  与 agent 同机裸跑开发时才用默认 `127.0.0.1:8791`；容器里改成 127.0.0.1 必现 503。

### AI 助手（agent）配置

`.env` 补三行（模型端点口径见 `.env.example` 注释；LiteLLM/Ollama/vLLM 均可）：

```bash
LLM_BASE_URL=http://<litellm-host>:4000/v1   # 末尾不带 /model
LLM_API_KEY=*** ASCII 64hex；粘贴时别带入 U+2026 省略号）
LLM_MODEL=general
docker compose up -d agent && docker compose restart server   # 改 .env 后重建 agent、重启 server 注入
```

agent 会话记忆存 `./agent/data/checkpoints.db`（卷挂载，重建容器不丢）。
容器内天然无宿主 `HTTP_PROXY` 污染；宿主机直接裸跑 agent 时需剥离代理 env（见 .env.example）。

## 3. 数据迁移（可选，把本机 sqlite 里的拓扑现状带上服务器）

前提：把本地 `topology/data/topology.db` scp 到服务器同路径。表 DDL 由 topology-svc 启动时自动创建，
所以先 `up -d` 确认 topology 起来，再跑迁移（脚本按 FK 顺序导入六表、保留显式 ID、幂等可重跑，
每表校验 MySQL 行数 ≥ sqlite 行数）：

```bash
docker compose --profile tools run --rm migrate
```

迁移后前端“拓扑”“链路审核”页应立即看到与本地一致的设备/链路；之后本地 sqlite 即弃用。
不迁移也可以：服务器上手动“同步设备 → 发现 LLDP → 审核”从零积累。

## 4. 升级 / 回滚 / 备份

```bash
git pull && docker compose build && docker compose up -d   # 升级
docker compose down                                        # 停止（数据在 mysql_data 卷与 ./server/data）
docker compose exec mysql mysqldump -uroot -p ityw_topology | gzip > topo-$(date +%F).sql.gz  # 备份
```

## 5. 常见问题

- **topology 启动即退出**：看 `docker compose logs topology`。`SELECT 1` 连接失败会重试 30 次×2s；
  若最终失败，多为 .env 密码与 mysql 卷已初始化的旧密码不一致——改 .env 或 `docker compose down -v` 清卷重来。
- **`/topo-api/*` 全部 404**：nginx 的 `location /topo-api/` 与 `proxy_pass .../api/` 尾部斜杠必须成对，勿改。
- **邮件通道**：服务器出网 25 端口常被云厂商封，SMTP 用 465(SSL) 或 587；配置在告警出口页保存后需打开总开关。
- **迁移报 RangeError**：不会——脚本对 node:sqlite 开了 `setReadBigInts`（speed_bps 实测有 4×10^16 脏值，超 JS 安全整数）。
- **端口冲突**：改 .env 的 `WEB_PORT`；server/topology/mysql 默认不映射宿主机端口，仅 nginx 80 对外。

## 6. 镜像构成

| 服务 | 基础镜像 | 说明 |
|---|---|---|
| server | node:22-alpine | `npm ci --omit=dev`，仅 express+nodemailer；配置全靠卷 |
| topology | node:22-alpine | express+mysql2；`TOPO_DB=mysql`；scripts/ 打入镜像供 migrate 复用 |
| web | node:22-alpine → nginx:1.27-alpine | `vite build` 产物拷入 nginx；nginx.conf 复刻 vite 代理规则 |
| mysql | mysql:8.0 | utf8mb4；命名卷 `mysql_data`；healthcheck 供 topology depends_on |
| agent | python:3.12-slim | LangGraph 助手（FastAPI :8791）；工具经 `server:8787/mcp`；记忆卷 `./agent/data` |
| open-webui | ghcr.io/open-webui/open-webui:v0.12.5 | 备用助手标签（iframe 经 nginx 3001）；可选，不想起可 `docker compose up -d --scale open-webui=0` |

### MySQL 按需备份

数据库监控页的「MySQL 备份」面板需要平台配置权限。后端运行环境须安装 Oracle MySQL 的 `mysqldump`，并将它加入 PATH，或者通过 `ITYW_MYSQLDUMP` 指定可执行文件的绝对路径。Docker 部署也需要在主后端运行环境提供兼容的客户端和只读挂载的连接选项文件。

1. 复制 `server/data/mysql-backup-targets.example.json` 为 `server/data/mysql-backup-targets.json`，配置实例名称、业务库列表和绝对 `defaultsFile` 路径。
2. 在 `defaultsFile` 中用 `[client]` 设置 `host`、`port`、`user`、`password` 及所需 TLS 选项。限制文件读取权限，并为备份使用专用账号。
3. 在数据库监控页发起备份。成功文件与任务记录保存在 `server/data/mysql-backups/`。请限制目录访问并纳入独立存储备份。首次使用请在隔离 MySQL 实例验证恢复。

Windows 上的 MySQL 也可以作为远程备份源。在 ITYW 后端的连接选项文件里填写 Windows 主机地址和 MySQL 端口，确保后端能访问该端口。`defaultsFile` 是 ITYW 后端运行环境中的路径。

需要为后续时间点恢复保留起点时，将对应目标的 `captureBinlogPosition` 设为 `true`。源库需启用 binlog，后端需使用支持 `--source-data` 的 Oracle MySQL 客户端，备份账号需具备该选项要求的权限。备份记录会显示文件和偏移量。

在同一目标配置中加入 `binlogArchiveDir`（ITYW 后端运行环境可写的独立存储绝对路径）即可开启归档。后端每分钟检查并拉取已轮转日志，需要 `mysql`、`mysqlbinlog` 客户端，可通过 `ITYW_MYSQL`、`ITYW_MYSQLBINLOG` 指定。账号需要列出日志及远程读取 binlog 的权限。每个归档目录由一个 ITYW 后端实例写入。当前活跃日志要等源库轮转后才会归档，轮询频率不等于恢复点间隔。指定时间回放尚未接入。
