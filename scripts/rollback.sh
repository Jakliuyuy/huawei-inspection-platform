#!/usr/bin/env bash
# 华为巡检云平台：生产秒级一键回退脚本（保留原镜像 huawei-inspection-backend:85c2f25）
#
# 用法：
#   1) 默认模式（秒级无损切回原镜像，保留最新业务数据与新增报告）：
#      ./scripts/rollback.sh
#
#   2) 数据库快照恢复模式（停容器 -> 保留现场 -> sqlite3.backup 恢复快照 -> 拉起原镜像）：
#      ./scripts/rollback.sh --restore-db [db_snapshot_path]
#      未指定 db_snapshot_path 时默认读取 /opt/docker/huawei-backups/latest-before-upgrade.db

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/docker/huawei}"
BACKUP_ROOT="${BACKUP_ROOT:-/opt/docker/huawei-backups}"
PRIMARY_IMAGE="${PRIMARY_IMAGE:-huawei-inspection-backend:85c2f25}"
FALLBACK_IMAGE="${FALLBACK_IMAGE:-huawei-inspection-backend:rollback-85c2f25}"
CONTAINER_NAME="${CONTAINER_NAME:-huawei-inspection-app}"
COMPOSE_PROJECT="${COMPOSE_PROJECT:-huawei}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8080/api/health}"
DB_OWNER="${DB_OWNER:-opc:opc}"

usage() {
    cat <<'EOF'
用法:
  ./scripts/rollback.sh
      默认秒级热切回 huawei-inspection-backend:85c2f25（若缺失则回落 rollback-85c2f25），
      完整保留当前 SQLite 数据库中的最新任务与报告。

  ./scripts/rollback.sh --restore-db [snapshot_path]
      停机保存当前 app.db 现场后，使用 sqlite3.backup() 从快照恢复数据库并切回原镜像。
      snapshot_path 省略时默认使用 /opt/docker/huawei-backups/latest-before-upgrade.db。

  ./scripts/rollback.sh --help
      显示本帮助信息。
EOF
}

RESTORE_DB=false
SNAPSHOT_PATH=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --restore-db)
            RESTORE_DB=true
            shift
            if [[ $# -gt 0 && "${1:-}" != -* ]]; then
                SNAPSHOT_PATH="$1"
                shift
            fi
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[ERROR] 未知参数: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

if [[ "${RESTORE_DB}" == "true" && -z "${SNAPSHOT_PATH}" ]]; then
    SNAPSHOT_PATH="${BACKUP_ROOT}/latest-before-upgrade.db"
fi

if [[ ! -d "${APP_DIR}" ]]; then
    echo "[ERROR] 部署目录不存在: ${APP_DIR}" >&2
    exit 1
fi

ENV_FILE="${APP_DIR}/.env"
if [[ ! -f "${ENV_FILE}" ]]; then
    echo "[ERROR] 环境配置文件不存在: ${ENV_FILE}" >&2
    exit 1
fi

# 1. 解析并校验原回退镜像存在
TARGET_IMAGE=""
if docker image inspect "${PRIMARY_IMAGE}" >/dev/null 2>&1; then
    TARGET_IMAGE="${PRIMARY_IMAGE}"
elif docker image inspect "${FALLBACK_IMAGE}" >/dev/null 2>&1; then
    TARGET_IMAGE="${FALLBACK_IMAGE}"
else
    echo "[ERROR] 未找到回退镜像 ${PRIMARY_IMAGE} 或 ${FALLBACK_IMAGE}，已中止操作！" >&2
    exit 1
fi

# 解析宿主机数据目录（兼容 .env 中的 DATA_HOST_PATH 或默认 ./data）
CONFIGURED_DATA_PATH="$(grep -E '^DATA_HOST_PATH=' "${ENV_FILE}" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//" || true)"
if [[ -z "${CONFIGURED_DATA_PATH}" ]]; then
    DATA_DIR="${APP_DIR}/data"
elif [[ "${CONFIGURED_DATA_PATH}" = /* ]]; then
    DATA_DIR="${CONFIGURED_DATA_PATH}"
else
    DATA_DIR="${APP_DIR}/${CONFIGURED_DATA_PATH#./}"
fi
DB_PATH="${DATA_DIR}/runtime/app.db"

if [[ "${RESTORE_DB}" == "true" ]]; then
    if [[ ! -f "${SNAPSHOT_PATH}" || ! -s "${SNAPSHOT_PATH}" ]]; then
        echo "[ERROR] 数据库快照文件不存在或为空: ${SNAPSHOT_PATH}" >&2
        exit 1
    fi
fi

echo "[INFO] 目标回退镜像: ${TARGET_IMAGE}"

# 2. 停止并移除当前容器（兼容旧 compose project 创建的同名容器）
echo "[INFO] 停止当前运行容器 ${CONTAINER_NAME} ..."
docker stop "${CONTAINER_NAME}" >/dev/null 2>&1 || true
docker rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true

# 3. 可选：恢复数据库一致性快照（保留回退前现场）
if [[ "${RESTORE_DB}" == "true" ]]; then
    mkdir -p "$(dirname "${DB_PATH}")"
    if [[ -f "${DB_PATH}" ]]; then
        SCENE_BACKUP="${DB_PATH}.before-rollback-$(date +%Y%m%d-%H%M%S)"
        echo "[INFO] 备份当前数据库现场至: ${SCENE_BACKUP}"
        if ! python3 - "${DB_PATH}" "${SCENE_BACKUP}" <<'PY' 2>/dev/null
import sqlite3
import sys

src = sqlite3.connect(sys.argv[1])
dst = sqlite3.connect(sys.argv[2])
try:
    src.backup(dst)
finally:
    dst.close()
    src.close()
PY
        then
            cp -a "${DB_PATH}" "${SCENE_BACKUP}"
        fi
    fi

    echo "[INFO] 正在从快照恢复数据库: ${SNAPSHOT_PATH} -> ${DB_PATH}"
    rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"
    python3 - "${SNAPSHOT_PATH}" "${DB_PATH}" <<'PY'
import sqlite3
import sys

src = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
dst = sqlite3.connect(sys.argv[2])
try:
    src.backup(dst)
finally:
    dst.close()
    src.close()
PY
    rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"

    OWNER_USER="${DB_OWNER%%:*}"
    if [[ "$(id -u)" -eq 0 ]] && id -u "${OWNER_USER}" >/dev/null 2>&1; then
        chown "${DB_OWNER}" "${DB_PATH}"
        if [[ -n "${SCENE_BACKUP:-}" && -f "${SCENE_BACKUP}" ]]; then
            chown "${DB_OWNER}" "${SCENE_BACKUP}"
        fi
    fi
fi

# 4. 原子更新 .env 中的 APP_IMAGE
TMP_ENV="${ENV_FILE}.rollback.$$"
trap 'rm -f "${TMP_ENV}"' EXIT
cp -a "${ENV_FILE}" "${TMP_ENV}"
grep -v '^APP_IMAGE=' "${ENV_FILE}" > "${TMP_ENV}" || true
printf 'APP_IMAGE=%s\n' "${TARGET_IMAGE}" >> "${TMP_ENV}"
mv -f "${TMP_ENV}" "${ENV_FILE}"
trap - EXIT

# 5. 使用固定 compose project 拉起原镜像容器
echo "[INFO] 启动回退容器 (project=${COMPOSE_PROJECT}, image=${TARGET_IMAGE}) ..."
(
    cd "${APP_DIR}"
    docker compose -p "${COMPOSE_PROJECT}" up -d --no-build
)

# 6. 轮询健康检查并打印运行镜像信息
echo "[INFO] 等待服务健康检查通过: ${HEALTH_URL}"
curl -fsS --retry 30 --retry-delay 1 --retry-connrefused "${HEALTH_URL}" >/dev/null
echo ""

RUNNING_INFO="$(docker inspect "${CONTAINER_NAME}" --format '{{.Config.Image}} | ImageID={{.Image}}')"
echo "[OK] 回退成功！当前运行实例: ${RUNNING_INFO}"
