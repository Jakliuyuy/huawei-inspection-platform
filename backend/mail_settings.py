"""运行期 SMTP 邮件网关配置与内置系统收件人白名单覆写。"""

from __future__ import annotations

import json
import smtplib
import sqlite3
import ssl
from typing import Any

from backend.config import MAX_EMAIL_RECIPIENTS, now_local
from backend.db import db_session
from backend.email_service import _build_message, is_valid_email

SMTP_CONFIG_KEY = "smtp_config"
GLOBAL_CC_CONFIG_KEY = "global_cc_recipients"
EMAIL_BODY_TEMPLATE_KEY = "email_body_template"
DEFAULT_EMAIL_BODY_TEMPLATE = "尊敬的领导，{M}月{D}日设备巡检结果无异常，见附件"
MAX_EMAIL_BODY_TEMPLATE_LENGTH = 2000
SMTP_TEST_TIMEOUT_SECONDS = 15


def get_email_body_template_settings() -> dict[str, Any]:
    default_result = {
        "template": DEFAULT_EMAIL_BODY_TEMPLATE,
        "default_template": DEFAULT_EMAIL_BODY_TEMPLATE,
        "customized": False,
        "updated_at": None,
        "updated_by": None,
    }
    try:
        with db_session() as conn:
            row = conn.execute(
                "SELECT value, updated_at, updated_by FROM app_settings WHERE key = ?",
                (EMAIL_BODY_TEMPLATE_KEY,),
            ).fetchone()
    except sqlite3.Error:
        return default_result
    if row is None:
        return default_result
    try:
        parsed = json.loads(row["value"])
    except (TypeError, ValueError):
        return default_result

    raw_template = parsed.get("template") if isinstance(parsed, dict) else parsed
    if not isinstance(raw_template, str):
        return default_result
    cleaned = raw_template.replace("\r\n", "\n").strip()
    if not cleaned:
        return default_result
    return {
        "template": cleaned,
        "default_template": DEFAULT_EMAIL_BODY_TEMPLATE,
        "customized": True,
        "updated_at": row["updated_at"],
        "updated_by": row["updated_by"],
    }


def get_effective_email_body_template() -> str:
    return get_email_body_template_settings()["template"]


def save_email_body_template(template: Any, updated_by: str) -> dict[str, Any]:
    if not isinstance(template, str):
        raise ValueError("邮件正文内容必须为文本")
    cleaned = template.replace("\r\n", "\n").strip()
    if not cleaned:
        raise ValueError("邮件正文内容不能为空")
    if len(cleaned) > MAX_EMAIL_BODY_TEMPLATE_LENGTH:
        raise ValueError(f"邮件正文内容不能超过 {MAX_EMAIL_BODY_TEMPLATE_LENGTH} 个字符")

    now_iso = now_local().isoformat()
    stored_payload = {"template": cleaned}
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO app_settings (key, value, updated_at, updated_by)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at,
                    updated_by = excluded.updated_by
                """,
                (
                    EMAIL_BODY_TEMPLATE_KEY,
                    json.dumps(stored_payload, ensure_ascii=False),
                    now_iso,
                    updated_by,
                ),
            )
    return {
        "template": cleaned,
        "default_template": DEFAULT_EMAIL_BODY_TEMPLATE,
        "customized": True,
        "updated_at": now_iso,
        "updated_by": updated_by,
    }


def reset_email_body_template() -> dict[str, Any]:
    with db_session() as conn:
        with conn:
            conn.execute("DELETE FROM app_settings WHERE key = ?", (EMAIL_BODY_TEMPLATE_KEY,))
    return {
        "template": DEFAULT_EMAIL_BODY_TEMPLATE,
        "default_template": DEFAULT_EMAIL_BODY_TEMPLATE,
        "customized": False,
        "updated_at": None,
        "updated_by": None,
    }


def _normalize_cc_recipients(raw_items: Any) -> list[str]:
    if not isinstance(raw_items, list):
        raise ValueError("抄送人列表必须为数组")
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in raw_items:
        addr = str(item).strip()
        if not addr:
            continue
        if not is_valid_email(addr):
            raise ValueError(f"抄送人地址 {addr} 格式不合法")
        key = addr.lower()
        if key not in seen:
            seen.add(key)
            cleaned.append(addr)
    if len(cleaned) > MAX_EMAIL_RECIPIENTS:
        raise ValueError(f"全局抄送人最多配置 {MAX_EMAIL_RECIPIENTS} 人")
    return cleaned


def get_global_cc_settings() -> dict[str, Any]:
    try:
        with db_session() as conn:
            row = conn.execute(
                "SELECT value, updated_at, updated_by FROM app_settings WHERE key = ?",
                (GLOBAL_CC_CONFIG_KEY,),
            ).fetchone()
    except sqlite3.Error:
        return {"recipients": [], "updated_at": None, "updated_by": None}
    if row is None:
        return {"recipients": [], "updated_at": None, "updated_by": None}
    try:
        parsed = json.loads(row["value"])
    except (TypeError, ValueError):
        return {"recipients": [], "updated_at": None, "updated_by": None}

    raw_list = parsed.get("recipients") if isinstance(parsed, dict) else parsed
    if not isinstance(raw_list, list):
        return {"recipients": [], "updated_at": row["updated_at"], "updated_by": row["updated_by"]}

    cleaned: list[str] = []
    seen: set[str] = set()
    for item in raw_list:
        if not isinstance(item, str):
            continue
        addr = item.strip()
        if not addr or not is_valid_email(addr):
            continue
        key = addr.lower()
        if key not in seen:
            seen.add(key)
            cleaned.append(addr)
    return {
        "recipients": cleaned,
        "updated_at": row["updated_at"],
        "updated_by": row["updated_by"],
    }


def get_global_cc_recipients() -> list[str]:
    return get_global_cc_settings()["recipients"]


def save_global_cc_recipients(recipients: list[Any], updated_by: str) -> dict[str, Any]:
    cleaned = _normalize_cc_recipients(recipients)
    now_iso = now_local().isoformat()
    stored_payload = {"recipients": cleaned}
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO app_settings (key, value, updated_at, updated_by)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at,
                    updated_by = excluded.updated_by
                """,
                (
                    GLOBAL_CC_CONFIG_KEY,
                    json.dumps(stored_payload, ensure_ascii=False),
                    now_iso,
                    updated_by,
                ),
            )
    return {
        "recipients": cleaned,
        "updated_at": now_iso,
        "updated_by": updated_by,
    }


def _parse_port(port: Any) -> int:
    if isinstance(port, bool):
        raise ValueError("SMTP 端口必须为 1 到 65535 之间的整数")
    try:
        port_val = int(port)
    except (TypeError, ValueError) as exc:
        raise ValueError("SMTP 端口必须为 1 到 65535 之间的整数") from exc
    if port_val < 1 or port_val > 65535:
        raise ValueError("SMTP 端口必须为 1 到 65535 之间的整数")
    return port_val


def _validate_host(host: Any) -> str:
    host_val = str(host or "").strip()
    if not host_val:
        raise ValueError("SMTP 服务器地址不能为空")
    if any(ch in host_val for ch in ("\r", "\n", "\t", " ")):
        raise ValueError("SMTP 服务器地址格式不合法")
    return host_val


def _validate_from_name(from_name: Any) -> str:
    value = str(from_name or "").strip()
    if any(ch in value for ch in ("\r", "\n")):
        raise ValueError("发件人名称不能包含换行符")
    return value


def _load_smtp_db_record() -> dict[str, Any] | None:
    try:
        with db_session() as conn:
            row = conn.execute(
                "SELECT value, updated_at, updated_by FROM app_settings WHERE key = ?",
                (SMTP_CONFIG_KEY,),
            ).fetchone()
    except sqlite3.Error:
        return None
    if row is None:
        return None
    try:
        data = json.loads(row["value"])
    except (TypeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    return {
        "host": str(data.get("host") or "").strip(),
        "port": int(data.get("port") or 465),
        "username": str(data.get("username") or "").strip(),
        "password": str(data.get("password") or ""),
        "from_name": str(data.get("from_name") or "").strip(),
        "updated_at": row["updated_at"],
        "updated_by": row["updated_by"],
    }


def get_effective_smtp_config(
    fallback_host: str,
    fallback_port: int,
    fallback_username: str,
    fallback_password: str,
    fallback_from_name: str,
) -> dict[str, Any]:
    record = _load_smtp_db_record()
    if record is not None:
        return {
            **record,
            "source": "database",
        }

    host_val = str(fallback_host or "").strip()
    port_val = int(fallback_port or 465)
    username_val = str(fallback_username or "").strip()
    password_val = str(fallback_password or "")
    from_name_val = str(fallback_from_name or "").strip()
    configured = bool(host_val and username_val and password_val)
    return {
        "host": host_val,
        "port": port_val,
        "username": username_val,
        "password": password_val,
        "from_name": from_name_val,
        "source": "env" if configured else "unconfigured",
        "updated_at": None,
        "updated_by": None,
    }


def get_smtp_settings_summary(
    fallback_host: str,
    fallback_port: int,
    fallback_username: str,
    fallback_password: str,
    fallback_from_name: str,
) -> dict[str, Any]:
    effective = get_effective_smtp_config(
        fallback_host=fallback_host,
        fallback_port=fallback_port,
        fallback_username=fallback_username,
        fallback_password=fallback_password,
        fallback_from_name=fallback_from_name,
    )
    has_password = bool(effective["password"])
    configured = bool(effective["host"] and effective["username"] and has_password)
    cc_info = get_global_cc_settings()
    body_info = get_email_body_template_settings()
    return {
        "host": effective["host"],
        "port": int(effective["port"]),
        "username": effective["username"],
        "from_name": effective["from_name"],
        "has_password": has_password,
        "configured": configured,
        "source": effective["source"],
        "updated_at": effective["updated_at"],
        "updated_by": effective["updated_by"],
        "cc_recipients": cc_info["recipients"],
        "cc_updated_at": cc_info["updated_at"],
        "cc_updated_by": cc_info["updated_by"],
        "body_template": body_info["template"],
        "default_body_template": body_info["default_template"],
        "body_template_customized": body_info["customized"],
        "body_updated_at": body_info["updated_at"],
        "body_updated_by": body_info["updated_by"],
    }


def save_smtp_settings(
    host: Any,
    port: Any,
    username: Any,
    password: Any,
    from_name: Any,
    updated_by: str,
    *,
    clear_password: bool = False,
    fallback_password: str = "",
) -> dict[str, Any]:
    host_val = _validate_host(host)
    port_val = _parse_port(port)
    username_val = str(username or "").strip()
    if username_val and not is_valid_email(username_val):
        raise ValueError("发件邮箱格式不合法")
    from_name_val = _validate_from_name(from_name) or "华为巡检云平台"

    existing = _load_smtp_db_record()
    raw_password = "" if password is None else str(password)
    if clear_password:
        final_password = ""
    elif raw_password:
        final_password = raw_password
    elif existing is not None:
        final_password = existing["password"]
    else:
        final_password = str(fallback_password or "")

    now_iso = now_local().isoformat()
    stored_payload = {
        "host": host_val,
        "port": port_val,
        "username": username_val,
        "password": final_password,
        "from_name": from_name_val,
    }
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO app_settings (key, value, updated_at, updated_by)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at,
                    updated_by = excluded.updated_by
                """,
                (
                    SMTP_CONFIG_KEY,
                    json.dumps(stored_payload, ensure_ascii=False),
                    now_iso,
                    updated_by,
                ),
            )

    has_password = bool(final_password)
    configured = bool(host_val and username_val and has_password)
    cc_info = get_global_cc_settings()
    body_info = get_email_body_template_settings()
    return {
        "host": host_val,
        "port": port_val,
        "username": username_val,
        "from_name": from_name_val,
        "has_password": has_password,
        "configured": configured,
        "source": "database",
        "updated_at": now_iso,
        "updated_by": updated_by,
        "cc_recipients": cc_info["recipients"],
        "cc_updated_at": cc_info["updated_at"],
        "cc_updated_by": cc_info["updated_by"],
        "body_template": body_info["template"],
        "default_body_template": body_info["default_template"],
        "body_template_customized": body_info["customized"],
        "body_updated_at": body_info["updated_at"],
        "body_updated_by": body_info["updated_by"],
    }


def reset_smtp_settings() -> None:
    with db_session() as conn:
        with conn:
            conn.execute("DELETE FROM app_settings WHERE key = ?", (SMTP_CONFIG_KEY,))


def test_smtp_settings(
    host: Any,
    port: Any,
    username: Any,
    password: Any,
    from_name: Any,
    test_recipient: str = "",
) -> str:
    host_val = _validate_host(host)
    port_val = _parse_port(port)
    username_val = str(username or "").strip()
    if not username_val or not is_valid_email(username_val):
        raise ValueError("发件邮箱不能为空且必须为合法邮箱格式")
    password_val = str(password or "")
    if not password_val:
        raise ValueError("请填写邮箱授权码或先保存有效授权码")
    from_name_val = _validate_from_name(from_name) or "华为巡检云平台"
    recipient_val = str(test_recipient or "").strip()
    if recipient_val and not is_valid_email(recipient_val):
        raise ValueError("测试收件邮箱格式不合法")

    context = ssl.create_default_context()
    with smtplib.SMTP_SSL(
        host_val,
        port_val,
        context=context,
        timeout=SMTP_TEST_TIMEOUT_SECONDS,
    ) as server:
        server.login(username_val, password_val)
        if recipient_val:
            subject = f"{from_name_val} - SMTP 邮件配置测试"
            body = (
                f"您好，\n\n"
                f"这是一封来自{from_name_val}的 SMTP 连通性测试邮件，说明发件邮箱与授权码配置正常。\n\n"
                f"发件服务器：{host_val}:{port_val}\n"
                f"发件账号：{username_val}\n"
                f"测试时间：{now_local().strftime('%Y-%m-%d %H:%M:%S')}\n"
            )
            msg = _build_message(
                username=username_val,
                from_name=from_name_val,
                to_addrs=[recipient_val],
                subject=subject,
                body=body,
            )
            refused = server.sendmail(username_val, [recipient_val], msg.as_string())
            if refused:
                raise RuntimeError(f"测试邮件被拒收: {', '.join(sorted(refused))}")
            return f"SMTP 登录验证成功，测试邮件已发送至 {recipient_val}"
    return "SMTP 服务器连接与登录验证成功"


def get_all_recipient_overrides() -> dict[str, list[str]]:
    try:
        with db_session() as conn:
            rows = conn.execute(
                "SELECT system_key, recipients_json FROM system_recipient_overrides"
            ).fetchall()
    except sqlite3.Error:
        return {}
    result: dict[str, list[str]] = {}
    for row in rows:
        try:
            parsed = json.loads(row["recipients_json"])
        except (TypeError, ValueError):
            continue
        if isinstance(parsed, list):
            result[str(row["system_key"])] = [
                str(addr).strip() for addr in parsed if isinstance(addr, str) and str(addr).strip()
            ]
    return result


def save_system_recipients_override(
    sys_key: str,
    recipients: list[Any],
    updated_by: str,
) -> list[str]:
    if not isinstance(recipients, list):
        raise ValueError("收件人白名单必须为数组")
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in recipients:
        addr = str(item).strip()
        if not addr:
            continue
        if not is_valid_email(addr):
            raise ValueError(f"收件人地址 {addr} 格式不合法")
        if addr not in seen:
            seen.add(addr)
            cleaned.append(addr)
    if len(cleaned) > MAX_EMAIL_RECIPIENTS:
        raise ValueError(f"单个系统最多配置 {MAX_EMAIL_RECIPIENTS} 个收件人")

    now_iso = now_local().isoformat()
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO system_recipient_overrides (system_key, recipients_json, updated_at, updated_by)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(system_key) DO UPDATE SET
                    recipients_json = excluded.recipients_json,
                    updated_at = excluded.updated_at,
                    updated_by = excluded.updated_by
                """,
                (
                    sys_key,
                    json.dumps(cleaned, ensure_ascii=False),
                    now_iso,
                    updated_by,
                ),
            )
    return cleaned


def reset_system_recipients_override(sys_key: str) -> None:
    with db_session() as conn:
        with conn:
            conn.execute(
                "DELETE FROM system_recipient_overrides WHERE system_key = ?",
                (sys_key,),
            )
