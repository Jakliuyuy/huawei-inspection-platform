# 华为巡检云平台部署说明

## 1. 准备环境

```bash
cp .env.example .env
mkdir -p data/runtime data/uploads data/reports
mkdir -p storage/backups
mkdir -p certs
```

- 修改 `.env` 中的默认管理员账号密码
- 当前默认 `docker-compose.yml` 只启动后端服务

## 2. 当前默认启动方式

```bash
docker compose up -d --build
```

镜像是多阶段构建，**前端在镜像里一起构建**，宿主机不需要装 Node。
容器只监听 `127.0.0.1:8080`，对外由系统 Nginx 反代。

默认服务监听：

```text
http://127.0.0.1:8080
```

可用性检查：

```bash
docker compose ps
curl http://127.0.0.1:8080/api/health
```

## 3. 环境变量

示例配置见 `.env.example`。

当前关键参数：

- `PORT`：服务端口，默认 `8080`
- `SESSION_HOURS`：登录会话时长，默认 `12`
- `RETENTION_DAYS`：任务和审计日志保留天数，默认 `30`
- `MAX_JOB_WORKERS`：后台任务线程数，默认 `2`
- `MAX_UPLOAD_BYTES`：上传总大小限制，默认 `209715200`
- `MAX_EXTRACTED_BYTES`：ZIP 解压总大小限制，默认 `1073741824`
- `MAX_EXTRACTED_FILES`：ZIP 解压文件数限制，默认 `5000`
- `MAX_EMAIL_FILES` / `MAX_EMAIL_RECIPIENTS`：单次发信的文件数与收件人数上限，各默认 `20`
- `SECURE_COOKIES`：不设置时按 `LOCAL_MODE` 自动取值（线上 `true` / 本地 `false`），一般无需配置
- `LOCAL_MODE`：免登录单用户模式，只监听 `127.0.0.1`。**线上务必保持 `false`**
- `FRONTEND_DIR`：前端产物目录，默认 `web/dist`；目录不存在则跳过静态托管
- `DEFAULT_ADMIN_USERNAME`：默认管理员用户名
- `DEFAULT_ADMIN_PASSWORD`：默认管理员密码。**留空会用代码兜底值，务必设成 ≥12 位随机字符**
- `SMTP_USERNAME` / `SMTP_PASSWORD`：留空则发信端点直接返回 400（测试环境正是靠这个保证不会误发）

## 4. 企业交付

当前仓库默认以单后端镜像交付：

- `huawei-inspection-backend`

构建镜像：

```bash
docker compose build
```

导出镜像：

```bash
bash scripts/export_images.sh
```

导入镜像：

```bash
bash scripts/load_images.sh
```

如需企业自定义模板或报告配置，可使用：

- `docker-compose.override-config.yml`
- `docker-compose.override-templates.yml`

启动方式：

```bash
docker compose -f docker-compose.yml -f docker-compose.override-config.yml up -d
docker compose -f docker-compose.yml -f docker-compose.override-templates.yml up -d
```

## 5. 数据目录

- `data/runtime/app.db`：SQLite 数据库
- `data/uploads/`：上传的原始日志和处理中间文件
- `data/reports/`：生成的 Word 报告和打包结果
- `data/inspection-systems/`：动态巡检系统的模板快照与生成的 VBS 脚本产物
- `data/log-batches/`：动态巡检严格模式上传的采集日志批次
- `assets/templates/`：内置系统 Word 模板
- `config/report.json`：内置系统与收件人白名单配置
- `storage/backups/`：备份文件

运行期数据和备份不进入镜像。

## 6. 系统网关

仓库内不再维护 Nginx 配置文件。

如果需要前端静态资源托管、反向代理和 HTTPS，请直接维护系统级配置：

- `/etc/nginx/conf.d`
- `/etc/nginx/nginx.conf`
- 证书文件路径由你当前主机的 Nginx 配置自行决定

### 6.1 后端隐含依赖的 Nginx 约定（必读）

以下几条不在仓库里，但后端代码直接依赖它们。改动任何一条都会让线上出问题，
而**本地开发全部测不出来**，因为本地走的是另一条代码分支。

| 约定 | 依赖它的代码 | 配错的后果 |
|---|---|---|
| `/api/*` 反代到 `127.0.0.1:8080` | 全部接口 | 整站不可用 |
| `/_protected-reports/*` 必须是 `internal`，alias 到 `data/reports/` | `backend/downloads.py` | **漏了 `internal` 时该路径就是免鉴权的公开下载入口**，而 job_id 形如 `20260727-001` 极易枚举 |
| `/app/` 指向前端产物目录，且带 `try_files ... /app/index.html` | 前端路由 | 刷新 `/app/tasks/xxx` 深链 404 |
| `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` | `backend/security.py:client_ip` | 登录限流退化为全站共用一个桶（任何人错 5 次全站锁 5 分钟），审计 IP 全部相同 |
| `client_max_body_size` ≥ `MAX_UPLOAD_BYTES`（默认 200M） | 上传接口 | 大包上传被 Nginx 直接拒绝 |
| `proxy_read_timeout` 足够长 | 上传 + 9 个系统生成 | 长任务被中断 |

`X-Accel-Redirect` 分支的触发条件是**请求里有没有 `X-Forwarded-For` 头**
（`backend/downloads.py`）。也就是说下载在本地和线上走的是完全不同的两段代码，
本地永远走 `FileResponse`。改动 `data/reports/` 的目录布局前务必意识到这一点。

上线后建议核对一次：

```bash
nginx -T | grep -A5 _protected-reports   # 确认有 internal
```

其余：静态资源缓存策略、HTTPS 证书与跳转规则按需配置。

## 7. 部署形态要点

- 镜像多阶段构建：node 阶段产出 `web/dist`，运行阶段只带运行必需文件，非 root 用户
- 镜像自带一份前端产物。Nginx 配了 `/app/` 就走 Nginx，没配则后端接管；
  两者共存，镜像那份同时是前端的第二个回滚源
- 容器与镜像内均有 `HEALTHCHECK`
- 启动时自动：建表/增量加列 → 重建报告索引 → 恢复异常中断任务 → 清理过期数据与暂存
- **数据库只追加可空列与新表**，新旧镜像互相兼容 —— 回滚镜像时数据库不必一起回退
- `data/` 始终外置，不进镜像
- Nginx 配置由系统 `/etc/nginx/conf.d` 统一管理，仓库不再维护

## 8. 验证命令

建议部署后执行：

```bash
python3 -m pytest                      # 报告黄金基线 + API 冒烟 + 本地模式
docker compose config
docker build -t huawei-inspection-backend:test .
cd web && npm run lint && npm run lint:css && npm run build
curl http://127.0.0.1:8080/api/health
```

其中 `pytest` 里的黄金基线会用真实日志跑一遍报告生成并逐字比对文本指纹，
是判断"改动有没有影响报告内容"的唯一可靠手段。基线数据在 `tests/golden/`，
**只有在人工确认差异符合预期后**才用 `python tests/make_golden.py` 刷新。

## 9. 首次登录

- 默认管理员账号密码来自 `.env`
- 首次登录后建议立即修改管理员密码，并创建正式用户

## 10. 生产 VPS 平滑发布、28080 隔离预演与秒级一键回退

> **注意**：宿主机 `127.0.0.1:18080` 已被其他监控容器占用，隔离数据库预演统一使用空闲端口 **`127.0.0.1:28080:8080`**，且预演容器严禁挂载生产数据卷。

### 10.1 构建前锁定原镜像回退锚点

保留现网稳定镜像标签 `huawei-inspection-backend:85c2f25` 不动，并额外打上防覆盖永久回退标签：

```bash
docker image tag huawei-inspection-backend:85c2f25 huawei-inspection-backend:rollback-85c2f25
```

### 10.2 独立 Git SHA 构建与 28080 隔离数据库预演（零流量影响）

```bash
NEW_SHA=$(git -C /opt/docker/huawei rev-parse --short=7 HEAD)
BACKUP_DIR="/opt/docker/huawei-backups/$(date +%Y%m%d-%H%M%S)-before-${NEW_SHA}"
install -d -m 0700 "$BACKUP_DIR" "$BACKUP_DIR/rehearsal/runtime"

docker build -t "huawei-inspection-backend:${NEW_SHA}" /opt/docker/huawei

# 使用 sqlite3.backup() 复制线上库到隔离预演目录，在 127.0.0.1:28080 预演迁移与健康检查
python3 - "/opt/docker/huawei/data/runtime/app.db" "$BACKUP_DIR/rehearsal/runtime/app.db" <<'PY'
import sqlite3, sys
source = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
target = sqlite3.connect(sys.argv[2])
source.backup(target)
target.close(); source.close()
PY
chown -R opc:opc "$BACKUP_DIR/rehearsal"

docker run --rm -d --name huawei-inspection-rehearsal \
  --env-file /opt/docker/huawei/.env -e DATA_ROOT=/app/data \
  -v "$BACKUP_DIR/rehearsal:/app/data" -p 127.0.0.1:28080:8080 \
  "huawei-inspection-backend:${NEW_SHA}"
curl -fsS --retry 20 --retry-delay 1 http://127.0.0.1:28080/api/health
docker rm -f huawei-inspection-rehearsal && rm -rf "$BACKUP_DIR/rehearsal"
```

### 10.3 停机一致性快照与 `.env` `APP_IMAGE` 秒级切换（中断 < 3s）

由于历史容器可能归属不同的 Compose Project，切换时先显式停删 `huawei-inspection-app`（不影响底层镜像与挂载数据），再统一由固定项目名 `-p huawei` 接管：

```bash
docker stop huawei-inspection-app && docker rm huawei-inspection-app

python3 - "/opt/docker/huawei/data/runtime/app.db" "$BACKUP_DIR/app.db" <<'PY'
import sqlite3, sys
source = sqlite3.connect(sys.argv[1])
target = sqlite3.connect(sys.argv[2])
source.backup(target)
target.close(); source.close()
PY
chown opc:opc "$BACKUP_DIR/app.db"
ln -sfn "$BACKUP_DIR/app.db" /opt/docker/huawei-backups/latest-before-upgrade.db
cp -a /opt/docker/huawei/.env "$BACKUP_DIR/.env.bak"

cd /opt/docker/huawei
sed -i '/^APP_IMAGE=/d' .env && echo "APP_IMAGE=huawei-inspection-backend:${NEW_SHA}" >> .env
docker compose -p huawei up -d --no-build
curl -fsS --retry 30 --retry-delay 1 http://127.0.0.1:8080/api/health
```

切换后建议验证登录、工作台任务筛选、任务诊断详情（含历史任务审计回退）、报告下载、动态日志批次与系统配置全景页。

### 10.4 秒级一键回退指南（`scripts/rollback.sh`）

数据库仅追加可空列（如 `jobs.audit_summary`），前后端均封装于同一镜像内，切换容器即实现前后端原子回退：

1. **默认秒级无损热切（推荐，完整保留升级期间新产生的任务与报告）**：

   ```bash
   /opt/docker/huawei/scripts/rollback.sh
   ```

   脚本会自动校验 `huawei-inspection-backend:85c2f25`（缺失时回落 `rollback-85c2f25`），原子写回 `.env` 的 `APP_IMAGE`、拉起原镜像容器并轮询 `http://127.0.0.1:8080/api/health` 确认绿灯。

2. **连同升级前数据库快照一并恢复（自动保留回退前 `app.db.before-rollback-*` 现场）**：

   ```bash
   # 默认恢复 /opt/docker/huawei-backups/latest-before-upgrade.db
   /opt/docker/huawei/scripts/rollback.sh --restore-db

   # 或指定任意备份快照路径
   /opt/docker/huawei/scripts/rollback.sh --restore-db /opt/docker/huawei-backups/<timestamp>/app.db
   ```

3. **两行手动极简应急回退命令**：

   ```bash
   cd /opt/docker/huawei && sed -i '/^APP_IMAGE=/d' .env && echo 'APP_IMAGE=huawei-inspection-backend:85c2f25' >> .env
   docker rm -f huawei-inspection-app 2>/dev/null || true && docker compose -p huawei up -d --no-build && curl -fsS --retry 15 --retry-delay 1 http://127.0.0.1:8080/api/health
   ```

旧镜像、数据库备份快照与回退前现场文件未经人工确认不得清理。
