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
from backend.config import API_PREFIX, config, now_local
from backend.db import db_connect, db_session
from backend.downloads import build_download_response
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
    if get_user_by_username(username):
        raise HTTPException(status_code=400, detail="用户名已存在")
    with db_session() as conn:
        with conn:
            conn.execute(
                "INSERT INTO users (username, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?)",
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


@router.get("/admin/system-configs")
async def api_admin_system_configs(request: Request) -> JSONResponse:
    require_admin(request)
    configs = load_config(config.config_path)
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
        recipients = [str(addr) for addr in (info.get("recipients") or []) if str(addr).strip()]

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
                "recipients": recipients,
            }
        )

    smtp_configured = bool(app_config.SMTP_USERNAME and app_config.SMTP_PASSWORD)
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
