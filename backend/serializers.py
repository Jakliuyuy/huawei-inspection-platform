"""数据库行 → API 响应的序列化。"""

from __future__ import annotations

from collections.abc import Iterable
import json
from pathlib import Path
import re
import sqlite3
from typing import Any

from backend.config import API_PREFIX, STATUS_LABELS, config
from backend.reports import format_file_size
from core.report_service import load_config

_RE_SECTION_HEADER = re.compile(r"^===\s*(.+?)\s*===$")
_RE_AUDIT_MATCHED = re.compile(r"^√\s*\[(\d+)\]\s*命中\s+(.+?)\s+via\s+(.+)$")
_RE_AUDIT_FAILED = re.compile(r"^×\s*\[(\d+)\]\s*匹配失败\s*\(IP:(.*?),\s*Host:(.*?)\)\s*$")
_RE_AUDIT_PREFIX_ERR = re.compile(r"^×\s*([^:：\s]+)\s*[:：]\s*(.+)$")
_RE_EXTRACT_IP = re.compile(r"(\d+\.\d+\.\d+\.[1-9]\d*)")
_RE_VIA_PAREN = re.compile(r"\(([^()]+)\)")


def _fallback_build_audit_lookup_configs(
    base_configs: dict[str, Any] | None = None,
    locked_versions: list[dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    merged: dict[str, dict[str, Any]] = {
        str(sys_key): dict(info)
        for sys_key, info in (base_configs or {}).items()
        if isinstance(info, dict)
    }
    for locked in locked_versions or []:
        if not isinstance(locked, dict) or not locked.get("system_key"):
            continue
        sys_key = str(locked["system_key"])
        display_name = str(locked.get("display_name") or sys_key)
        snapshot = locked.get("config") if isinstance(locked.get("config"), dict) else {}
        devices = snapshot.get("devices") if isinstance(snapshot.get("devices"), list) else []
        hosts: dict[str, str] = {}
        for dev in devices:
            if not isinstance(dev, dict):
                continue
            dev_name = str(dev.get("name") or "")
            if isinstance(dev.get("table_index"), int):
                hosts[str(dev["table_index"] + 1)] = dev_name
            if dev.get("order") is not None:
                hosts.setdefault(str(dev["order"]), dev_name)
        merged[sys_key] = {
            **merged.get(sys_key, {}),
            "display_name": display_name,
            "hosts": hosts,
            "devices": devices,
        }
    return merged


def _lookup_slot_device(sys_info: dict[str, Any], slot_index: int) -> tuple[str, str]:
    """根据 (sys_info, 1-based slot_index) 反查 (config_host, config_ip)。"""
    hosts = sys_info.get("hosts")
    config_host = str(hosts.get(str(slot_index), "")) if isinstance(hosts, dict) else ""
    config_ip = ""
    devices = sys_info.get("devices")
    if isinstance(devices, list):
        for dev in devices:
            if not isinstance(dev, dict):
                continue
            table_idx = dev.get("table_index")
            if (isinstance(table_idx, int) and table_idx + 1 == slot_index) or (
                not isinstance(table_idx, int) and dev.get("order") == slot_index
            ):
                if not config_host:
                    config_host = str(dev.get("name") or "")
                config_ip = str(dev.get("ip") or "")
                break
    return config_host, config_ip


def _extract_valid_ip(text: str) -> str:
    for ip in _RE_EXTRACT_IP.findall(text):
        if not ip.startswith(("127.", "0.", "1.23.", "1.3.")):
            return ip
    return ""


def _fallback_parse_audit_lines(
    lines: Iterable[str],
    configs: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    lookup = configs or {}
    display_to_key: dict[str, str] = {}
    for sys_key, info in lookup.items():
        if isinstance(info, dict):
            display_to_key[str(info.get("display_name") or sys_key)] = str(sys_key)
        display_to_key.setdefault(str(sys_key), str(sys_key))

    groups: list[dict[str, Any]] = []
    groups_by_key: dict[str, dict[str, Any]] = {}
    current_group: dict[str, Any] | None = None

    def ensure_group(sys_key: str, display_name: str | None = None) -> dict[str, Any]:
        if sys_key in groups_by_key:
            return groups_by_key[sys_key]
        info = lookup.get(sys_key)
        resolved_display = (
            display_name
            or (str(info.get("display_name")) if isinstance(info, dict) and info.get("display_name") else sys_key)
        )
        group: dict[str, Any] = {
            "system_key": sys_key,
            "display_name": resolved_display,
            "matched_count": 0,
            "failed_count": 0,
            "items": [],
        }
        groups_by_key[sys_key] = group
        groups.append(group)
        return group

    line_iter = lines.splitlines() if isinstance(lines, str) else lines
    for raw_line in line_iter:
        raw = str(raw_line).strip()
        if not raw:
            continue

        header_match = _RE_SECTION_HEADER.match(raw)
        if header_match:
            title = header_match.group(1).strip()
            sys_key = display_to_key.get(title, title)
            current_group = ensure_group(sys_key, title)
            continue

        matched_match = _RE_AUDIT_MATCHED.match(raw)
        if matched_match:
            slot_idx = int(matched_match.group(1))
            log_file = matched_match.group(2).strip()
            via = matched_match.group(3).strip()
            group = current_group or ensure_group("unknown", "未知系统")
            sys_info = lookup.get(group["system_key"], {})
            if not isinstance(sys_info, dict):
                sys_info = {}
            config_host, config_ip = _lookup_slot_device(sys_info, slot_idx)
            ip = config_ip or _extract_valid_ip(via) or _extract_valid_ip(log_file)
            via_inner = ""
            if "设备名" in via or "业务代号" in via:
                paren = _RE_VIA_PAREN.search(via)
                if paren:
                    via_inner = paren.group(1).strip()
            host = config_host or via_inner or Path(log_file).stem
            group["items"].append(
                {
                    "index": slot_idx,
                    "ok": True,
                    "status": "matched",
                    "ip": ip,
                    "host": host,
                    "template_host": config_host or via_inner,
                    "log_file": log_file,
                    "via": via,
                    "raw": raw,
                }
            )
            group["matched_count"] += 1
            continue

        failed_match = _RE_AUDIT_FAILED.match(raw)
        if failed_match:
            slot_idx = int(failed_match.group(1))
            raw_ip = failed_match.group(2).strip()
            raw_host = failed_match.group(3).strip()
            group = current_group or ensure_group("unknown", "未知系统")
            sys_info = lookup.get(group["system_key"], {})
            if not isinstance(sys_info, dict):
                sys_info = {}
            config_host, config_ip = _lookup_slot_device(sys_info, slot_idx)
            group["items"].append(
                {
                    "index": slot_idx,
                    "ok": False,
                    "status": "failed",
                    "ip": raw_ip or config_ip,
                    "host": config_host or raw_host,
                    "template_host": raw_host,
                    "log_file": "",
                    "via": "",
                    "raw": raw,
                }
            )
            group["failed_count"] += 1
            continue

        if raw.startswith("×"):
            prefix_match = _RE_AUDIT_PREFIX_ERR.match(raw)
            target_group = current_group
            if prefix_match:
                candidate = prefix_match.group(1).strip()
                if candidate in display_to_key:
                    target_group = ensure_group(display_to_key[candidate])
            if target_group is None:
                target_group = ensure_group("system", "系统执行")
            target_group["items"].append(
                {
                    "index": 0,
                    "ok": False,
                    "status": "error",
                    "ip": "",
                    "host": "",
                    "template_host": "",
                    "log_file": "",
                    "via": "",
                    "raw": raw,
                }
            )
            target_group["failed_count"] += 1

    return [group for group in groups if group["items"]]


try:
    from core.report_service import build_audit_lookup_configs, parse_audit_lines
except ImportError:
    build_audit_lookup_configs = _fallback_build_audit_lookup_configs
    parse_audit_lines = _fallback_parse_audit_lines


def _row_get(row: sqlite3.Row | dict[str, Any], key: str, default: Any = None) -> Any:
    if isinstance(row, dict):
        return row.get(key, default)
    return row[key] if key in row.keys() else default


def _safe_load_configs() -> dict[str, Any]:
    try:
        return load_config(config.config_path)
    except Exception:
        return {}


def status_label(status: str) -> str:
    return STATUS_LABELS.get(status, status)


def clamp_progress(value: int | None) -> int:
    if value is None:
        return 0
    return max(0, min(100, int(value)))


def timeline_steps(job: sqlite3.Row) -> list[dict[str, Any]]:
    steps = [
        ("任务已创建", "已进入任务队列", bool(job["created_at"])),
        ("开始处理", "工作线程已接管任务", bool(job["started_at"])),
        ("日志识别", "识别日志根目录和上传结构", job["status"] in {"running", "completed", "failed"}),
        ("报告生成", job["status_detail"] or "等待生成报告", clamp_progress(job["progress"]) >= 10),
        ("结果打包", "生成压缩包供下载", clamp_progress(job["progress"]) >= 95 or bool(job["bundle_path"])),
        ("任务完成", "可以下载报告结果", job["status"] == "completed"),
    ]
    if job["status"] == "failed":
        steps[-1] = ("任务失败", job["error_message"] or "处理过程中发生错误", True)
    return [
        {
            "step": index,
            "title": title,
            "description": desc,
            "active": active,
        }
        for index, (title, desc, active) in enumerate(steps, 1)
    ]


def serialize_job(
    row: sqlite3.Row,
    *,
    include_audit: bool = False,
    configs: dict[str, Any] | None = None,
) -> dict[str, Any]:
    raw_generated = _row_get(row, "generated_files")
    generated_files = json.loads(raw_generated) if raw_generated else []
    raw_output_path = _row_get(row, "output_path")
    output_dir = Path(raw_output_path) if raw_output_path else None

    generated_entries: list[dict[str, Any]] = []
    for file_path in generated_files:
        path = Path(file_path)
        resolved = (
            path
            if path.is_file()
            else (
                output_dir / path.name
                if output_dir is not None and (output_dir / path.name).is_file()
                else None
            )
        )
        size_bytes: int | None = None
        size_label: str | None = None
        if resolved is not None:
            try:
                size_bytes = resolved.stat().st_size
                size_label = format_file_size(size_bytes)
            except OSError:
                size_bytes = None
                size_label = None
        generated_entries.append(
            {
                "name": path.name,
                "download_url": f"{API_PREFIX}/jobs/{row['id']}/files/{path.name}",
                "size_bytes": size_bytes,
                "size": size_label,
            }
        )

    raw_selected = _row_get(row, "selected_systems")
    selected_systems: list[str] = json.loads(raw_selected) if raw_selected else []
    raw_locked = _row_get(row, "locked_versions")
    locked_versions: list[dict[str, Any]] = json.loads(raw_locked) if raw_locked else []

    effective_configs = configs if configs is not None else _safe_load_configs()
    name_map: dict[str, str] = {
        str(sys_key): str(info.get("display_name") or sys_key)
        for sys_key, info in effective_configs.items()
        if isinstance(info, dict)
    }
    for locked in locked_versions:
        if isinstance(locked, dict) and locked.get("system_key"):
            sys_key = str(locked["system_key"])
            name_map[sys_key] = str(locked.get("display_name") or sys_key)

    selected_system_names = (
        [name_map.get(str(sys_key), str(sys_key)) for sys_key in selected_systems]
        if selected_systems
        else []
    )

    audit_summary: list[dict[str, Any]] | None = None
    if include_audit:
        raw_audit = _row_get(row, "audit_summary")
        if raw_audit:
            try:
                parsed = json.loads(raw_audit)
                if isinstance(parsed, list):
                    audit_summary = parsed
            except (TypeError, ValueError):
                audit_summary = None
        if audit_summary is None and output_dir is not None:
            audit_file = output_dir / "audit_matching_result.txt"
            if audit_file.is_file():
                try:
                    lines = audit_file.read_text(encoding="utf-8", errors="ignore").splitlines()
                    lookup = build_audit_lookup_configs(effective_configs, locked_versions)
                    audit_summary = parse_audit_lines(lines, lookup)
                except OSError:
                    audit_summary = None

    bundle_path = _row_get(row, "bundle_path")
    return {
        "id": row["id"],
        "status": row["status"],
        "status_label": status_label(row["status"]),
        "progress": clamp_progress(row["progress"]),
        "status_detail": row["status_detail"] or "",
        "created_at": row["created_at"],
        "started_at": row["started_at"],
        "finished_at": row["finished_at"],
        "username": row["username"],
        "log_root": row["log_root"],
        "report_date": _row_get(row, "report_date"),
        "selected_systems": selected_systems,
        "selected_system_names": selected_system_names,
        "log_batch_id": _row_get(row, "log_batch_id"),
        "locked_versions": locked_versions,
        "error_message": row["error_message"],
        "bundle_available": bool(bundle_path),
        "bundle_download_url": f"{API_PREFIX}/jobs/{row['id']}/download" if bundle_path else None,
        "generated_files": generated_entries,
        "timeline": timeline_steps(row),
        "audit_summary": audit_summary,
    }


def serialize_user(row: sqlite3.Row) -> dict[str, Any]:
    keys = row.keys()
    return {
        "id": row["id"],
        "username": row["username"],
        "is_admin": bool(row["is_admin"]),
        "is_active": bool(row["is_active"]) if "is_active" in keys and row["is_active"] is not None else True,
        "role_label": "管理员" if row["is_admin"] else "普通用户",
        "job_count": int(row["job_count"]) if "job_count" in keys and row["job_count"] is not None else 0,
        "created_at": row["created_at"],
        "last_login_at": row["last_login_at"],
    }


def serialize_audit(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "username": row["username"] or "匿名",
        "action": row["action"],
        "detail": row["detail"],
        "ip_address": row["ip_address"],
    }
