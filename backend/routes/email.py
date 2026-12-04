"""报告邮件发送。

两道安全约束在这里汇合，改动时务必保留：
  1. 附件路径必须来自 generated_files 白名单（resolve_job_report_path）
  2. 收件人必须是 config/report.json 白名单的子集，否则 403
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from backend.audit import record_audit
from backend.auth import require_user
from backend.config import (
    API_PREFIX,
    MAX_EMAIL_FILES,
    MAX_EMAIL_RECIPIENTS,
    SMTP_FROM_NAME,
    SMTP_HOST,
    SMTP_PASSWORD,
    SMTP_PORT,
    SMTP_USERNAME,
)
from backend.payloads import read_json
from backend.email_service import is_valid_email, send_emails
from backend.mail import (
    build_email_body,
    build_email_subject,
    email_group_key,
    suggested_recipients_for_file,
)
from backend.mail_settings import get_effective_smtp_config, get_global_cc_recipients
from backend.paths import job_report_names, resolve_job_report_path
from backend.queries import ensure_job_access, get_job
import json

router = APIRouter(prefix=API_PREFIX)


def _job_recipients(job, file_name: str) -> list[str]:
    locked = json.loads(job["locked_versions"]) if job["locked_versions"] else []
    for item in locked:
        if file_name.startswith(item["system_key"]) or file_name.startswith(item["display_name"]):
            return [address for address in item.get("recipients", []) if is_valid_email(address)]
    return suggested_recipients_for_file(file_name)


def _effective_cc(to_addrs: list[str], global_cc: list[str]) -> list[str]:
    to_lower = {addr.strip().lower() for addr in to_addrs if addr and addr.strip()}
    return [addr for addr in global_cc if addr.strip().lower() not in to_lower]


@router.get("/jobs/{job_id}/email-suggestions")
async def api_job_email_suggestions(request: Request, job_id: str) -> JSONResponse:
    user = require_user(request)
    job = ensure_job_access(get_job(job_id), user)
    suggestions = [
        {"name": name, "recipients": _job_recipients(job, name)}
        for name in job_report_names(job)
    ]
    return JSONResponse({"suggestions": suggestions, "cc_recipients": get_global_cc_recipients()})


def _group_email_request(job, payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    files_to_send = payload.get("files", [])
    if not isinstance(files_to_send, list) or not files_to_send:
        raise HTTPException(status_code=400, detail="没有指定要发送的文件")
    if len(files_to_send) > MAX_EMAIL_FILES:
        raise HTTPException(status_code=400, detail=f"单次最多发送 {MAX_EMAIL_FILES} 个文件")

    groups: dict[str, dict[str, Any]] = {}
    for entry in files_to_send:
        if not isinstance(entry, dict):
            continue
        file_name = str(entry.get("name", ""))
        raw_recipients = entry.get("recipients", [])
        if not file_name or not isinstance(raw_recipients, list) or not raw_recipients:
            continue
        path = resolve_job_report_path(job, file_name)
        recipients = list(dict.fromkeys(str(addr).strip() for addr in raw_recipients))
        if len(recipients) > MAX_EMAIL_RECIPIENTS:
            raise HTTPException(status_code=400, detail=f"单个文件最多指定 {MAX_EMAIL_RECIPIENTS} 个收件人")
        allowed = set(_job_recipients(job, path.name))
        for addr in recipients:
            if not is_valid_email(addr):
                raise HTTPException(status_code=400, detail=f"收件人地址 {addr} 格式不合法")
            if addr not in allowed:
                raise HTTPException(status_code=403, detail=f"收件人 {addr} 不在 {path.name} 的允许范围内")
        key = email_group_key(path.name, recipients)
        if key not in groups:
            groups[key] = {"recipients": recipients, "paths": []}
        if path not in groups[key]["paths"]:
            groups[key]["paths"].append(path)
    return groups


@router.post("/jobs/{job_id}/preview-email")
async def api_preview_email(request: Request, job_id: str) -> JSONResponse:
    user = require_user(request)
    job = ensure_job_access(get_job(job_id), user)
    if not job["output_path"]:
        raise HTTPException(status_code=400, detail="任务尚未生成报告文件")

    payload = await read_json(request)
    groups = _group_email_request(job, payload)
    if not groups:
        raise HTTPException(status_code=400, detail="没有指定要预览的文件或有效收件人")

    smtp = get_effective_smtp_config(
        fallback_host=SMTP_HOST,
        fallback_port=SMTP_PORT,
        fallback_username=SMTP_USERNAME,
        fallback_password=SMTP_PASSWORD,
        fallback_from_name=SMTP_FROM_NAME,
    )
    smtp_configured = bool(smtp["host"] and smtp["username"] and smtp["password"])
    global_cc = get_global_cc_recipients()
    report_date = str(job["report_date"] or "").strip() or None

    emails: list[dict[str, Any]] = []
    missing_files: list[str] = []
    for group in groups.values():
        attachments: list[dict[str, Any]] = []
        attached_names: list[str] = []
        for file_path in group["paths"]:
            if not file_path.exists():
                missing_files.append(file_path.name)
                continue
            attachments.append({"name": file_path.name, "size_bytes": file_path.stat().st_size})
            attached_names.append(file_path.name)
        if not attached_names:
            continue
        emails.append(
            {
                "to_addrs": group["recipients"],
                "cc_addrs": _effective_cc(group["recipients"], global_cc),
                "subject": build_email_subject(attached_names, report_date=report_date),
                "body": build_email_body(attached_names, report_date=report_date),
                "attachments": attachments,
                "merged": len(attachments) > 1,
            }
        )

    return JSONResponse(
        {
            "total_emails": len(emails),
            "total_attachments": sum(len(item["attachments"]) for item in emails),
            "from_name": smtp["from_name"] or "",
            "from_address": smtp["username"] or "",
            "smtp_configured": smtp_configured,
            "cc_recipients": global_cc,
            "emails": emails,
            "missing_files": missing_files,
        }
    )


@router.post("/jobs/{job_id}/send-email")
async def api_send_email(request: Request, job_id: str) -> JSONResponse:
    user = require_user(request)
    job = ensure_job_access(get_job(job_id), user)
    if not job["output_path"]:
        raise HTTPException(status_code=400, detail="任务尚未生成报告文件")
    smtp = get_effective_smtp_config(
        fallback_host=SMTP_HOST,
        fallback_port=SMTP_PORT,
        fallback_username=SMTP_USERNAME,
        fallback_password=SMTP_PASSWORD,
        fallback_from_name=SMTP_FROM_NAME,
    )
    if not smtp["host"] or not smtp["username"] or not smtp["password"]:
        raise HTTPException(status_code=400, detail="邮件服务未配置，请联系管理员设置 SMTP 发件邮箱与授权码")

    payload = await read_json(request)
    groups = _group_email_request(job, payload)
    # 抄送人严格仅从管理员后台全局配置读取，强制附带且自动排除已在主送列表中的地址
    global_cc = get_global_cc_recipients()

    report_date = str(job["report_date"] or "").strip() or None
    results: list[dict] = []
    errors: list[dict] = []

    def deliver() -> None:
        messages: list[dict[str, Any]] = []
        for group in groups.values():
            all_attachments: list[tuple[str, bytes]] = []
            attached_names: list[str] = []
            for file_path in group["paths"]:
                if not file_path.exists():
                    errors.append({"name": file_path.name, "error": "文件不存在"})
                    continue
                with open(file_path, "rb") as f:
                    all_attachments.append((file_path.name, f.read()))
                attached_names.append(file_path.name)

            if not all_attachments:
                continue

            messages.append(
                {
                    "to_addrs": group["recipients"],
                    "cc_addrs": _effective_cc(group["recipients"], global_cc),
                    "subject": build_email_subject(attached_names, report_date=report_date),
                    "body": build_email_body(attached_names, report_date=report_date),
                    "attachments": all_attachments,
                    "names": attached_names,
                }
            )

        if not messages:
            return

        try:
            outcomes = send_emails(
                smtp_host=smtp["host"],
                smtp_port=smtp["port"],
                username=smtp["username"],
                password=smtp["password"],
                from_name=smtp["from_name"],
                messages=messages,
            )
        except Exception as exc:
            for message in messages:
                errors.append({"name": "/".join(message["names"]), "error": str(exc)})
            return

        for message, outcome in zip(messages, outcomes):
            if outcome.get("ok"):
                results.append(
                    {
                        "files": message["names"],
                        "recipients": message["to_addrs"],
                        "cc": message["cc_addrs"],
                    }
                )
                continue
            refused = outcome.get("refused") or []
            detail = outcome.get("error") or f"收件人被拒收: {', '.join(refused)}"
            errors.append({"name": "/".join(message["names"]), "error": detail})

    await run_in_threadpool(deliver)

    sent_detail = "; ".join(
        f"{'/'.join(item['files'])} -> {', '.join(item['recipients'])}"
        + (f"（抄送: {', '.join(item['cc'])}）" if item.get("cc") else "")
        for item in results
    ) or "无"
    failed_detail = "; ".join(f"{item['name']}: {item['error']}" for item in errors) or "无"
    record_audit(
        user["id"],
        "send_email",
        f"任务 {job_id} 发送邮件: 成功 {len(results)} 封，失败 {len(errors)} 个；成功明细 {sent_detail}；失败明细 {failed_detail}",
        request,
    )

    if errors and not results:
        error_detail = "; ".join(f"{e['name']}: {e['error']}" for e in errors)
        raise HTTPException(status_code=500, detail=error_detail)

    return JSONResponse({"ok": len(errors) == 0, "sent": results, "errors": errors})
