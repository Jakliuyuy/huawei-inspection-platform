"""管理端：用户、任务、报告归档、内置配置全景与审计。"""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

import backend.config as app_config
from backend.audit import record_audit
from backend.auth import clear_user_sessions, get_user_by_username, require_admin
from backend.config import API_PREFIX, LOCAL_USERNAME, config, now_local
from backend.db import db_connect, db_session
from backend.downloads import build_download_response
from backend.mail_settings import (
    get_all_recipient_overrides,
    get_effective_smtp_config,
    get_smtp_settings_summary,
    reset_email_body_template,
    reset_smtp_settings,
    reset_system_recipients_override,
    save_email_body_template,
    save_global_cc_recipients,
    save_smtp_settings,
    save_system_recipients_override,
    test_smtp_settings,
)
from backend.pagination import build as build_page
from backend.pagination import normalize as normalize_page
from backend.paths import resolve_admin_report_path
from backend.payloads import read_json
from backend.persistence import list_admin_users as list_admin_users_impl
from backend.persistence import list_audits_page as list_audits_page_impl
from backend.queries import (
    list_jobs_page,
    list_report_date_stats,
    list_report_files_for_user,
    list_report_user_stats,
)
from backend.reports import format_file_size
from backend.security import hash_password
from backend.serializers import serialize_audit, serialize_job, serialize_user
from backend.storage import delete_job_storage, sync_job_bundle
from backend.upload_sessions import output_name_template
from core.log_layout import system_dir_candidates
from core.report_service import load_config

router = APIRouter(prefix=API_PREFIX)


def list_admin_users() -> list[sqlite3.Row]:
    return list_admin_users_impl(db_connect=db_connect)


def list_audits_page(
    page: int,
    page_size: int,
    *,
    action: str | None = None,
    username: str | None = None,
    q: str | None = None,
) -> tuple[list[sqlite3.Row], int, list[str]]:
    return list_audits_page_impl(
        db_connect=db_connect,
        page=page,
        page_size=page_size,
        action=action,
        username=username,
        q=q,
    )


def _smtp_fallback_kwargs() -> dict[str, Any]:
    return {
        "fallback_host": app_config.SMTP_HOST,
        "fallback_port": app_config.SMTP_PORT,
        "fallback_username": app_config.SMTP_USERNAME,
        "fallback_password": app_config.SMTP_PASSWORD,
        "fallback_from_name": app_config.SMTP_FROM_NAME,
    }


def _count_active_admins(conn: sqlite3.Connection) -> int:
    row = conn.execute(
        "SELECT COUNT(*) FROM users WHERE is_admin = 1 AND COALESCE(is_active, 1) = 1"
    ).fetchone()
    return int(row[0]) if row else 0


@router.get("/admin/users")
async def api_admin_users(request: Request) -> JSONResponse:
    require_admin(request)
    return JSONResponse([serialize_user(row) for row in list_admin_users()])


@router.post("/admin/users")
async def api_admin_create_user(request: Request) -> JSONResponse:
    admin = require_admin(request)
    payload = await read_json(request)
    username = str(payload.get("username", "")).strip()
    password = str(payload.get("password", ""))
    is_admin = int(bool(payload.get("is_admin", False)))
    if not username or not password:
        raise HTTPException(status_code=400, detail="用户名和密码不能为空")
    if len(password.strip()) < 8:
        raise HTTPException(status_code=400, detail="密码长度不能少于 8 位")
    if get_user_by_username(username):
        raise HTTPException(status_code=400, detail="用户名已存在")
    with db_session() as conn:
        with conn:
            conn.execute(
                "INSERT INTO users (username, password_hash, is_admin, is_active, created_at) VALUES (?, ?, ?, 1, ?)",
                (username, hash_password(password), is_admin, now_local().isoformat()),
            )
    record_audit(admin["id"], "user_created", f"创建用户 {username}", request)
    return JSONResponse({"ok": True})


@router.put("/admin/users/{target_user_id}/password")
async def api_admin_reset_password(request: Request, target_user_id: int) -> JSONResponse:
    admin = require_admin(request)
    payload = await read_json(request)
    new_password = str(payload.get("new_password", "")).strip()
    if len(new_password) < 8:
        raise HTTPException(status_code=400, detail="新密码长度不能少于 8 位")
    with db_session() as conn:
        target_user = conn.execute("SELECT id, username FROM users WHERE id = ?", (target_user_id,)).fetchone()
        if not target_user:
            raise HTTPException(status_code=404, detail="用户不存在")
        with conn:
            conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new_password), target_user_id))
    clear_user_sessions(target_user_id)
    record_audit(admin["id"], "password_reset", f"管理员重置用户 {target_user['username']} 的密码", request)
    return JSONResponse({"ok": True})


@router.put("/admin/users/{target_user_id}/role")
async def api_admin_update_user_role(request: Request, target_user_id: int) -> JSONResponse:
    admin = require_admin(request)
    payload = await read_json(request)
    if "is_admin" not in payload or not isinstance(payload.get("is_admin"), bool):
        raise HTTPException(status_code=400, detail="请提供有效的管理员标识 is_admin")
    next_is_admin = bool(payload["is_admin"])
    if target_user_id == admin["id"]:
        raise HTTPException(status_code=400, detail="不能修改当前登录账号的管理员权限")

    with db_session() as conn:
        target_user = conn.execute(
            "SELECT id, username, is_admin, COALESCE(is_active, 1) AS is_active FROM users WHERE id = ?",
            (target_user_id,),
        ).fetchone()
        if not target_user:
            raise HTTPException(status_code=404, detail="用户不存在")
        if target_user["username"] == LOCAL_USERNAME and not next_is_admin:
            raise HTTPException(status_code=400, detail="不能取消本地内置账号的管理员权限")
        if bool(target_user["is_admin"]) and not next_is_admin and bool(target_user["is_active"]):
            if _count_active_admins(conn) <= 1:
                raise HTTPException(status_code=400, detail="不能取消最后一名启用管理员的权限")
        with conn:
            conn.execute(
                "UPDATE users SET is_admin = ? WHERE id = ?",
                (int(next_is_admin), target_user_id),
            )

    role_text = "管理员" if next_is_admin else "普通用户"
    record_audit(
        admin["id"],
        "user_role_updated",
        f"管理员将用户 {target_user['username']} 调整为{role_text}",
        request,
    )
    return JSONResponse({"ok": True, "user_id": target_user_id, "is_admin": next_is_admin})


@router.put("/admin/users/{target_user_id}/status")
async def api_admin_update_user_status(request: Request, target_user_id: int) -> JSONResponse:
    admin = require_admin(request)
    payload = await read_json(request)
    if "is_active" not in payload or not isinstance(payload.get("is_active"), bool):
        raise HTTPException(status_code=400, detail="请提供有效的账号状态 is_active")
    next_is_active = bool(payload["is_active"])
    if target_user_id == admin["id"] and not next_is_active:
        raise HTTPException(status_code=400, detail="不能停用当前登录账号")

    with db_session() as conn:
        target_user = conn.execute(
            "SELECT id, username, is_admin, COALESCE(is_active, 1) AS is_active FROM users WHERE id = ?",
            (target_user_id,),
        ).fetchone()
        if not target_user:
            raise HTTPException(status_code=404, detail="用户不存在")
        if target_user["username"] == LOCAL_USERNAME and not next_is_active:
            raise HTTPException(status_code=400, detail="不能停用本地内置账号")
        if not next_is_active and bool(target_user["is_admin"]) and bool(target_user["is_active"]):
            if _count_active_admins(conn) <= 1:
                raise HTTPException(status_code=400, detail="不能停用最后一名启用状态的管理员")
        with conn:
            conn.execute(
                "UPDATE users SET is_active = ? WHERE id = ?",
                (int(next_is_active), target_user_id),
            )

    if not next_is_active:
        clear_user_sessions(target_user_id)
    action_text = "启用" if next_is_active else "停用"
    record_audit(
        admin["id"],
        "user_status_updated",
        f"管理员{action_text}用户 {target_user['username']}",
        request,
    )
    return JSONResponse({"ok": True, "user_id": target_user_id, "is_active": next_is_active})


@router.delete("/admin/users/{target_user_id}")
async def api_admin_delete_user(request: Request, target_user_id: int) -> JSONResponse:
    admin = require_admin(request)
    if target_user_id == admin["id"]:
        raise HTTPException(status_code=400, detail="不能删除当前登录账号")

    with db_session() as conn:
        target_user = conn.execute(
            "SELECT id, username, is_admin, COALESCE(is_active, 1) AS is_active FROM users WHERE id = ?",
            (target_user_id,),
        ).fetchone()
        if not target_user:
            raise HTTPException(status_code=404, detail="用户不存在")
        if target_user["username"] == LOCAL_USERNAME:
            raise HTTPException(status_code=400, detail="不能删除本地内置账号")
        if bool(target_user["is_admin"]) and bool(target_user["is_active"]):
            if _count_active_admins(conn) <= 1:
                raise HTTPException(status_code=400, detail="不能删除最后一名启用状态的管理员")

        job_count = conn.execute("SELECT COUNT(*) FROM jobs WHERE user_id = ?", (target_user_id,)).fetchone()[0]
        report_count = conn.execute("SELECT COUNT(*) FROM report_files WHERE user_id = ?", (target_user_id,)).fetchone()[0]
        batch_count = conn.execute("SELECT COUNT(*) FROM log_batches WHERE user_id = ?", (target_user_id,)).fetchone()[0]
        if job_count > 0 or report_count > 0 or batch_count > 0:
            raise HTTPException(
                status_code=409,
                detail="该用户存在关联的巡检任务或报告归档，请改用「停用账号」或先清理其任务",
            )

        with conn:
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (target_user_id,))
            conn.execute("DELETE FROM upload_sessions WHERE user_id = ?", (target_user_id,))
            conn.execute("UPDATE audit_logs SET user_id = NULL WHERE user_id = ?", (target_user_id,))
            conn.execute(
                "UPDATE inspection_system_versions SET created_by = NULL WHERE created_by = ?",
                (target_user_id,),
            )
            conn.execute("DELETE FROM users WHERE id = ?", (target_user_id,))

    record_audit(admin["id"], "user_deleted", f"管理员删除用户 {target_user['username']}", request)
    return JSONResponse({"ok": True, "user_id": target_user_id})


@router.put("/admin/announcement")
async def api_update_announcement(request: Request) -> JSONResponse:
    user = require_admin(request)
    payload = await read_json(request)
    content = str(payload.get("content", "")).strip()
    if not content:
        raise HTTPException(status_code=400, detail="公告内容不能为空")
    with db_session() as conn:
        with conn:
            conn.execute(
                "UPDATE announcements SET content = ?, updated_at = ?, updated_by = ? WHERE id = 1",
                (content, now_local().isoformat(), user["username"]),
            )
    record_audit(user["id"], "announcement_updated", "更新系统公告", request)
    return JSONResponse({"ok": True, "content": content})


@router.get("/admin/jobs")
async def api_admin_jobs(
    request: Request,
    page: int = 1,
    page_size: int = 20,
    status: str | None = None,
    q: str | None = None,
) -> JSONResponse:
    admin = require_admin(request)
    safe_page, safe_page_size = normalize_page(page, page_size)
    configs = load_config(config.config_path)
    rows, total, stats = list_jobs_page(
        admin,
        safe_page,
        safe_page_size,
        status=status,
        q=q,
        configs=configs,
    )
    return JSONResponse(
        build_page(
            [serialize_job(row, include_audit=False, configs=configs) for row in rows],
            safe_page,
            safe_page_size,
            total,
            stats=stats,
        )
    )


@router.delete("/admin/jobs/{job_id}")
async def api_admin_delete_job(request: Request, job_id: str) -> JSONResponse:
    admin = require_admin(request)
    with db_session() as conn:
        job = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if not job:
            raise HTTPException(status_code=404, detail="任务不存在")
        if job["status"] in {"queued", "running"}:
            raise HTTPException(status_code=400, detail="处理中任务不可删除")
        with conn:
            conn.execute("DELETE FROM report_files WHERE job_id = ?", (job_id,))
            conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
    delete_job_storage(job)
    record_audit(admin["id"], "job_deleted", f"管理员删除任务 {job_id}", request)
    return JSONResponse({"ok": True})


@router.get("/admin/reports/dates")
async def api_report_dates(request: Request) -> JSONResponse:
    require_admin(request)
    return JSONResponse(list_report_date_stats())


@router.get("/admin/reports/users")
async def api_report_users(request: Request, date: str) -> JSONResponse:
    require_admin(request)
    return JSONResponse(list_report_user_stats(date))


@router.get("/admin/reports/files")
async def api_report_files(request: Request, date: str, user: str) -> JSONResponse:
    require_admin(request)
    items = [
        {
            **item,
            "download_url": f"{API_PREFIX}/admin/reports/{item['job_id']}/{item['name']}/download",
        }
        for item in list_report_files_for_user(date, user)
    ]
    return JSONResponse(items)


@router.get("/admin/reports/{job_id}/{file_name}/download")
async def api_admin_download_report(request: Request, job_id: str, file_name: str) -> Response:
    admin = require_admin(request)
    path = resolve_admin_report_path(job_id, file_name)
    if not path.exists():
        raise HTTPException(status_code=404, detail="报告文件不存在")
    record_audit(admin["id"], "report_download", f"管理员下载报告 {path.name}", request)
    return build_download_response(request, path, path.name)


@router.delete("/admin/reports/{job_id}/{file_name}")
async def api_admin_delete_report(request: Request, job_id: str, file_name: str) -> JSONResponse:
    admin = require_admin(request)
    path = resolve_admin_report_path(job_id, file_name)
    if not path.exists():
        raise HTTPException(status_code=404, detail="报告文件不存在")

    with db_session() as conn:
        job = conn.execute(
            "SELECT id, output_path, bundle_path, generated_files FROM jobs WHERE id = ?",
            (job_id,),
        ).fetchone()

    filtered_files: list[str] = []
    output_dir = path.parent
    current_bundle: str | None = None
    if job is not None:
        generated_files = json.loads(job["generated_files"]) if job["generated_files"] else []
        filtered_files = [item for item in generated_files if Path(item).name != path.name]
        if job["output_path"]:
            output_dir = Path(job["output_path"])
        current_bundle = job["bundle_path"]

    def _delete_and_repack() -> str | None:
        path.unlink(missing_ok=True)
        remaining = (
            filtered_files
            if job is not None
            else [str(item) for item in sorted(output_dir.glob("*.docx")) if item.is_file()]
        )
        new_bundle = sync_job_bundle(job_id, output_dir, current_bundle, remaining)
        if output_dir.exists() and not any(output_dir.iterdir()):
            output_dir.rmdir()
        return new_bundle

    new_bundle_path = await run_in_threadpool(_delete_and_repack)

    with db_session() as conn:
        with conn:
            if job is not None:
                conn.execute(
                    "UPDATE jobs SET generated_files = ?, bundle_path = ? WHERE id = ?",
                    (json.dumps(filtered_files, ensure_ascii=False), new_bundle_path, job_id),
                )
            conn.execute("DELETE FROM report_files WHERE job_id = ? AND file_name = ?", (job_id, path.name))

    record_audit(admin["id"], "report_deleted", f"管理员删除报告 {path.name}", request)
    return JSONResponse({"ok": True})


@router.get("/admin/audits")
async def api_admin_audits(
    request: Request,
    page: int = 1,
    page_size: int = 20,
    action: str | None = None,
    username: str | None = None,
    q: str | None = None,
) -> JSONResponse:
    require_admin(request)
    safe_page, safe_page_size = normalize_page(page, page_size)
    audits, total, actions = list_audits_page(
        safe_page,
        safe_page_size,
        action=action,
        username=username,
        q=q,
    )
    return JSONResponse(
        build_page(
            [serialize_audit(item) for item in audits],
            safe_page,
            safe_page_size,
            total,
            actions=actions,
        )
    )


@router.get("/admin/email-settings")
async def api_admin_get_email_settings(request: Request) -> JSONResponse:
    require_admin(request)
    return JSONResponse(get_smtp_settings_summary(**_smtp_fallback_kwargs()))


@router.put("/admin/email-settings")
async def api_admin_update_email_settings(request: Request) -> JSONResponse:
    admin = require_admin(request)
    payload = await read_json(request)
    if bool(payload.get("reset_to_env", False)):
        reset_smtp_settings()
        record_audit(admin["id"], "smtp_config_reset", "管理员恢复 SMTP 配置为环境变量默认", request)
        return JSONResponse(get_smtp_settings_summary(**_smtp_fallback_kwargs()))

    try:
        summary = save_smtp_settings(
            host=payload.get("host", ""),
            port=payload.get("port", app_config.SMTP_PORT),
            username=payload.get("username", ""),
            password=payload.get("password", ""),
            from_name=payload.get("from_name", app_config.SMTP_FROM_NAME),
            updated_by=admin["username"],
            clear_password=bool(payload.get("clear_password", False)),
            fallback_password=app_config.SMTP_PASSWORD,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    record_audit(
        admin["id"],
        "smtp_config_updated",
        (
            f"管理员更新 SMTP 配置: host={summary['host']}, port={summary['port']}, "
            f"username={summary['username'] or '(未配置)'}, has_password={summary['has_password']}"
        ),
        request,
    )
    return JSONResponse(summary)


@router.put("/admin/email-settings/cc")
async def api_admin_update_email_cc(request: Request) -> JSONResponse:
    admin = require_admin(request)
    payload = await read_json(request)
    raw_cc = payload.get("cc_recipients")
    if not isinstance(raw_cc, list):
        raise HTTPException(status_code=400, detail="cc_recipients 必须是抄送人邮箱数组")
    try:
        saved = save_global_cc_recipients(raw_cc, admin["username"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    record_audit(
        admin["id"],
        "email_cc_updated",
        f"管理员更新全局抄送人（共 {len(saved['recipients'])} 人）",
        request,
    )
    return JSONResponse(
        {
            "ok": True,
            "cc_recipients": saved["recipients"],
            "cc_updated_at": saved["updated_at"],
            "cc_updated_by": saved["updated_by"],
        }
    )


@router.put("/admin/email-settings/body")
async def api_admin_update_email_body(request: Request) -> JSONResponse:
    admin = require_admin(request)
    payload = await read_json(request)
    if bool(payload.get("reset", False)):
        restored = reset_email_body_template()
        record_audit(admin["id"], "email_body_reset", "管理员恢复邮件发送正文为默认模板", request)
        return JSONResponse(
            {
                "ok": True,
                "body_template": restored["template"],
                "default_body_template": restored["default_template"],
                "body_template_customized": restored["customized"],
                "body_updated_at": restored["updated_at"],
                "body_updated_by": restored["updated_by"],
            }
        )

    raw_body = payload.get("body_template")
    try:
        saved = save_email_body_template(raw_body, admin["username"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    record_audit(
        admin["id"],
        "email_body_updated",
        f"管理员更新邮件发送正文模板（长度 {len(saved['template'])} 字）",
        request,
    )
    return JSONResponse(
        {
            "ok": True,
            "body_template": saved["template"],
            "default_body_template": saved["default_template"],
            "body_template_customized": saved["customized"],
            "body_updated_at": saved["updated_at"],
            "body_updated_by": saved["updated_by"],
        }
    )


@router.post("/admin/email-settings/test")
async def api_admin_test_email_settings(request: Request) -> JSONResponse:
    admin = require_admin(request)
    raw_body = await request.body()
    payload = await read_json(request) if raw_body.strip() else {}

    effective = get_effective_smtp_config(**_smtp_fallback_kwargs())
    host = payload.get("host")
    if host is None or str(host).strip() == "":
        host = effective["host"]
    port = payload.get("port")
    if port is None or port == "":
        port = effective["port"]
    username = payload.get("username")
    if username is None or str(username).strip() == "":
        username = effective["username"]
    password = payload.get("password")
    if password is None or str(password) == "":
        password = effective["password"]
    from_name = payload.get("from_name")
    if from_name is None or str(from_name).strip() == "":
        from_name = effective["from_name"]
    test_recipient = str(payload.get("test_recipient") or "").strip()

    try:
        message = await run_in_threadpool(
            test_smtp_settings,
            host,
            port,
            username,
            password,
            from_name,
            test_recipient,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        record_audit(
            admin["id"],
            "smtp_test_sent",
            f"SMTP 连通测试失败: host={host}, port={port}, recipient={test_recipient or '(仅登录)'}, error={exc}",
            request,
        )
        raise HTTPException(status_code=400, detail=f"SMTP 连接或登录失败: {exc}") from exc

    record_audit(
        admin["id"],
        "smtp_test_sent",
        f"SMTP 连通测试成功: host={host}, port={port}, recipient={test_recipient or '(仅登录)'}",
        request,
    )
    return JSONResponse({"ok": True, "message": message})


@router.put("/admin/system-configs/{sys_key}/recipients")
async def api_admin_update_system_recipients(request: Request, sys_key: str) -> JSONResponse:
    admin = require_admin(request)
    configs = load_config(config.config_path)
    sys_info = configs.get(sys_key)
    if not isinstance(sys_info, dict):
        raise HTTPException(status_code=404, detail="未找到指定的内置系统配置")

    payload = await read_json(request)
    default_recipients = [str(addr).strip() for addr in (sys_info.get("recipients") or []) if str(addr).strip()]

    if bool(payload.get("reset", False)):
        reset_system_recipients_override(sys_key)
        record_audit(
            admin["id"],
            "system_recipients_reset",
            f"管理员恢复系统 {sys_key} 邮件白名单为默认配置",
            request,
        )
        return JSONResponse(
            {
                "ok": True,
                "system_key": sys_key,
                "recipients": default_recipients,
                "recipients_overridden": False,
            }
        )

    raw_recipients = payload.get("recipients")
    if not isinstance(raw_recipients, list):
        raise HTTPException(status_code=400, detail="recipients 必须是收件人邮箱数组")
    try:
        saved = save_system_recipients_override(sys_key, raw_recipients, admin["username"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    record_audit(
        admin["id"],
        "system_recipients_updated",
        f"管理员更新系统 {sys_key} 邮件白名单（共 {len(saved)} 人）",
        request,
    )
    return JSONResponse(
        {
            "ok": True,
            "system_key": sys_key,
            "recipients": saved,
            "recipients_overridden": True,
        }
    )


@router.get("/admin/system-configs")
async def api_admin_system_configs(request: Request) -> JSONResponse:
    require_admin(request)
    configs = load_config(config.config_path)
    overrides = get_all_recipient_overrides()
    systems_payload: list[dict[str, Any]] = []

    for sys_key, info in configs.items():
        if not isinstance(info, dict):
            continue
        display_name = str(info.get("display_name", sys_key))
        monthly = bool(info.get("monthly", False))
        is_english_name = bool(info.get("is_english_name", False))

        raw_aliases = info.get("dir_aliases")
        extra_aliases = [str(alias) for alias in raw_aliases] if isinstance(raw_aliases, list) else []
        dir_aliases = list(dict.fromkeys([*system_dir_candidates(sys_key), *extra_aliases]))

        template_name = str(info.get("template", ""))
        template_path = (config.template_dir / template_name) if template_name else None
        template_exists = bool(template_path and template_path.is_file())
        template_size: str | None = None
        if template_exists and template_path is not None:
            try:
                template_size = format_file_size(template_path.stat().st_size)
            except OSError:
                template_exists = False
                template_size = None

        raw_hosts = info.get("hosts")
        host_items = raw_hosts.items() if isinstance(raw_hosts, dict) else ()
        sorted_hosts = sorted(
            host_items,
            key=lambda pair: (0, int(pair[0])) if str(pair[0]).isdigit() else (1, str(pair[0])),
        )
        hosts_list = [
            {
                "index": int(idx) if str(idx).isdigit() else str(idx),
                "name": str(host_name),
            }
            for idx, host_name in sorted_hosts
        ]
        host_names = [item["name"] for item in hosts_list]
        host_count = len(hosts_list)
        default_recipients = [str(addr).strip() for addr in (info.get("recipients") or []) if str(addr).strip()]
        recipients_overridden = sys_key in overrides
        effective_recipients = list(overrides[sys_key]) if recipients_overridden else default_recipients

        systems_payload.append(
            {
                "key": sys_key,
                "display_name": display_name,
                "monthly": monthly,
                "is_english_name": is_english_name,
                "dir_aliases": dir_aliases,
                "template": template_name,
                "template_exists": template_exists,
                "template_size": template_size,
                "output_name_template": output_name_template(sys_key, info),
                "host_count": host_count,
                "unconfigured_hosts": host_count == 0,
                "hosts": hosts_list,
                "host_names": host_names,
                "recipients": effective_recipients,
                "default_recipients": default_recipients,
                "recipients_overridden": recipients_overridden,
            }
        )

    smtp_summary = get_smtp_settings_summary(**_smtp_fallback_kwargs())
    smtp_configured = bool(smtp_summary["configured"])
    templates_ready = sum(1 for item in systems_payload if item["template_exists"])
    total_hosts = sum(item["host_count"] for item in systems_payload)

    return JSONResponse(
        {
            "smtp_configured": smtp_configured,
            "total_systems": len(systems_payload),
            "templates_ready": templates_ready,
            "total_hosts": total_hosts,
            "systems": systems_payload,
        }
    )
