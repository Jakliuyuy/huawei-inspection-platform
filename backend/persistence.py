from __future__ import annotations

from contextlib import closing
import shutil
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence


type DbConnect = Callable[[], sqlite3.Connection]
type NowLocal = Callable[[], datetime]

VALID_JOB_STATUS_FILTERS = frozenset({"", "all", "active", "completed", "failed", "queued", "running"})

STANDARD_AUDIT_ACTIONS: tuple[str, ...] = (
    "login",
    "logout",
    "password_changed",
    "login_failed",
    "upload_created",
    "log_batch_created",
    "log_batch_files_added",
    "job_created",
    "job_completed",
    "job_failed",
    "download_bundle",
    "download_file",
    "report_download",
    "system_artifact_download",
    "send_email",
    "user_created",
    "password_reset",
    "announcement_updated",
    "system_draft_created",
    "system_draft_updated",
    "system_version_built",
    "system_version_validated",
    "system_version_published",
    "system_version_activated",
    "job_deleted",
    "report_deleted",
    "system_draft_deleted",
    "smtp_config_updated",
    "smtp_config_reset",
    "smtp_test_sent",
    "system_recipients_updated",
    "system_recipients_reset",
    "user_role_updated",
    "user_status_updated",
    "user_deleted",
)


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def remove_job_paths(job_id: str, paths: Iterable[str | None]) -> None:
    for value in paths:
        if not value:
            continue
        path = Path(value)
        parent = path.parent
        # 上传/报告目录形如 <root>/<job_id>/<子目录>，父目录名与 job_id 相符时才整体删除
        if parent.name == job_id and parent.is_dir():
            shutil.rmtree(parent, ignore_errors=True)
            continue
        if path.is_file():
            path.unlink(missing_ok=True)
        elif path.is_dir():
            shutil.rmtree(path, ignore_errors=True)


def cleanup_expired_data(
    *,
    db_connect: DbConnect,
    now_local: NowLocal,
    retention_days: int,
) -> None:
    cutoff = now_local() - timedelta(days=retention_days)
    expired: list[tuple[str, list[str | None]]] = []
    # 磁盘删除放到事务外，避免长时间持有写锁导致运行中的任务写进度失败
    with closing(db_connect()) as conn:
        with conn:
            conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now_local().isoformat(),))
            jobs = conn.execute(
                "SELECT id, input_path, output_path, bundle_path, finished_at FROM jobs WHERE finished_at IS NOT NULL"
            ).fetchall()
            for job in jobs:
                finished_at = datetime.fromisoformat(job["finished_at"])
                if finished_at >= cutoff:
                    continue
                expired.append(
                    (job["id"], [job["input_path"], job["output_path"], job["bundle_path"]])
                )
                conn.execute("DELETE FROM jobs WHERE id = ?", (job["id"],))
            conn.execute("DELETE FROM audit_logs WHERE created_at < ?", (cutoff.isoformat(),))
    for job_id, paths in expired:
        remove_job_paths(job_id, paths)


def recover_incomplete_jobs(*, db_connect: DbConnect, now_local: NowLocal) -> None:
    with closing(db_connect()) as conn:
        with conn:
            conn.execute(
                """
                UPDATE jobs
                SET status = 'failed',
                    progress = CASE WHEN progress >= 100 THEN progress ELSE 100 END,
                    status_detail = '服务重启，任务已中断',
                    finished_at = COALESCE(finished_at, ?),
                    error_message = COALESCE(error_message, '服务重启前任务未完成，请重新提交')
                WHERE status IN ('queued', 'running')
                """,
                (now_local().isoformat(),),
            )


def summarize_job_stats(conn: sqlite3.Connection, user: sqlite3.Row) -> dict[str, int]:
    if user["is_admin"]:
        row = conn.execute(
            """
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN status IN ('queued', 'running') THEN 1 ELSE 0 END) AS active,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
            FROM jobs
            """
        ).fetchone()
    else:
        row = conn.execute(
            """
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN status IN ('queued', 'running') THEN 1 ELSE 0 END) AS active,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
            FROM jobs
            WHERE user_id = ?
            """,
            (user["id"],),
        ).fetchone()
    return {
        "total": row["total"] or 0,
        "active": row["active"] or 0,
        "completed": row["completed"] or 0,
        "failed": row["failed"] or 0,
    }


def list_jobs_page(
    *,
    db_connect: DbConnect,
    user: sqlite3.Row,
    page: int,
    page_size: int,
    status: str | None = None,
    q: str | None = None,
    matched_system_keys: Sequence[str] = (),
) -> tuple[list[sqlite3.Row], int, dict[str, int]]:
    status_norm = (status or "").strip().lower()
    if status_norm not in VALID_JOB_STATUS_FILTERS:
        raise ValueError(f"invalid status filter: {status}")

    keyword = (q or "").strip()
    offset = (page - 1) * page_size

    where_clauses: list[str] = []
    params: list[Any] = []

    if not user["is_admin"]:
        where_clauses.append("jobs.user_id = ?")
        params.append(user["id"])

    has_extra_filter = False
    if status_norm == "active":
        where_clauses.append("jobs.status IN ('queued', 'running')")
        has_extra_filter = True
    elif status_norm in {"completed", "failed", "queued", "running"}:
        where_clauses.append("jobs.status = ?")
        params.append(status_norm)
        has_extra_filter = True

    if keyword:
        has_extra_filter = True
        pattern = f"%{_escape_like(keyword)}%"
        search_terms = [
            "jobs.id LIKE ? ESCAPE '\\'",
            "users.username LIKE ? ESCAPE '\\'",
            "COALESCE(jobs.report_date, '') LIKE ? ESCAPE '\\'",
            "COALESCE(jobs.selected_systems, '') LIKE ? ESCAPE '\\'",
            "COALESCE(jobs.locked_versions, '') LIKE ? ESCAPE '\\'",
        ]
        params.extend([pattern] * 5)
        for sys_key in matched_system_keys:
            search_terms.append("COALESCE(jobs.selected_systems, '') LIKE ? ESCAPE '\\'")
            params.append(f'%"{_escape_like(sys_key)}"%')
        where_clauses.append(f"({' OR '.join(search_terms)})")

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

    with closing(db_connect()) as conn:
        stats = summarize_job_stats(conn, user)
        if has_extra_filter:
            total = conn.execute(
                f"""
                SELECT COUNT(*)
                FROM jobs JOIN users ON users.id = jobs.user_id
                {where_sql}
                """,
                params,
            ).fetchone()[0]
        else:
            total = stats["total"]

        rows = conn.execute(
            f"""
            SELECT jobs.*, users.username
            FROM jobs JOIN users ON users.id = jobs.user_id
            {where_sql}
            ORDER BY jobs.created_at DESC
            LIMIT ? OFFSET ?
            """,
            [*params, page_size, offset],
        ).fetchall()

    return rows, total, stats


def list_admin_users(*, db_connect: DbConnect) -> list[sqlite3.Row]:
    with closing(db_connect()) as conn:
        return conn.execute(
            """
            SELECT
                users.id,
                users.username,
                users.is_admin,
                COALESCE(users.is_active, 1) AS is_active,
                users.created_at,
                users.last_login_at,
                COALESCE(job_stats.job_count, 0) AS job_count
            FROM users
            LEFT JOIN (
                SELECT user_id, COUNT(*) AS job_count
                FROM jobs
                GROUP BY user_id
            ) AS job_stats ON job_stats.user_id = users.id
            ORDER BY users.created_at
            """
        ).fetchall()


def list_audits_page(
    *,
    db_connect: DbConnect,
    page: int,
    page_size: int,
    action: str | None = None,
    username: str | None = None,
    q: str | None = None,
) -> tuple[list[sqlite3.Row], int, list[str]]:
    offset = (page - 1) * page_size
    where_clauses: list[str] = []
    params: list[Any] = []

    action_val = (action or "").strip()
    if action_val and action_val.lower() != "all":
        where_clauses.append("audit_logs.action = ?")
        params.append(action_val)

    username_val = (username or "").strip()
    if username_val:
        where_clauses.append("COALESCE(users.username, '匿名') = ?")
        params.append(username_val)

    keyword = (q or "").strip()
    if keyword:
        pattern = f"%{_escape_like(keyword)}%"
        where_clauses.append(
            "("
            "COALESCE(users.username, '匿名') LIKE ? ESCAPE '\\' OR "
            "audit_logs.action LIKE ? ESCAPE '\\' OR "
            "audit_logs.detail LIKE ? ESCAPE '\\' OR "
            "COALESCE(audit_logs.ip_address, '') LIKE ? ESCAPE '\\'"
            ")"
        )
        params.extend([pattern] * 4)

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

    with closing(db_connect()) as conn:
        audits = conn.execute(
            f"""
            SELECT audit_logs.*, users.username
            FROM audit_logs LEFT JOIN users ON users.id = audit_logs.user_id
            {where_sql}
            ORDER BY audit_logs.created_at DESC
            LIMIT ? OFFSET ?
            """,
            [*params, page_size, offset],
        ).fetchall()
        total = conn.execute(
            f"""
            SELECT COUNT(*)
            FROM audit_logs LEFT JOIN users ON users.id = audit_logs.user_id
            {where_sql}
            """,
            params,
        ).fetchone()[0]
        db_actions = [
            row["action"]
            for row in conn.execute(
                "SELECT DISTINCT action FROM audit_logs WHERE action IS NOT NULL AND action != '' ORDER BY action"
            ).fetchall()
        ]

    actions = list(dict.fromkeys([*STANDARD_AUDIT_ACTIONS, *db_actions]))
    return audits, total, actions
