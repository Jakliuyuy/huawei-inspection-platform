"""邮件分组、主题正文构造与收件人白名单解析。"""

from __future__ import annotations

from datetime import date
from pathlib import Path
import re

from backend.config import config, now_local
from backend.email_service import get_system_recipients_for_file, is_valid_email
from backend.mail_settings import get_all_recipient_overrides, get_effective_email_body_template

RE_ISO_DATE = re.compile(r"(\d{4})-(\d{2})-(\d{2})")
RE_COMPACT_DATE = re.compile(r"(\d{4})(\d{2})(\d{2})")
RE_WEEKLY_CROSS_YEAR = re.compile(r"(\d{4})\.(\d{1,2})\.(\d{1,2})-(\d{4})\.(\d{1,2})\.(\d{1,2})")
RE_WEEKLY_SAME_YEAR = re.compile(r"(\d{4})-(\d{1,2})\.(\d{1,2})-(\d{1,2})\.(\d{1,2})")
RE_NM_SHORT_PREFIX = re.compile(r"^NM[123](?!\d)")
RE_REPORT_TAIL = re.compile(r"(?:日巡检报告|周巡检报告|月巡检报告|巡检报告)$")


def _safe_date(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _parse_date_candidate(text: str) -> date | None:
    value = str(text or "").strip()
    if not value:
        return None

    m = RE_ISO_DATE.search(value)
    if m:
        parsed = _safe_date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        if parsed is not None:
            return parsed

    m = RE_WEEKLY_CROSS_YEAR.search(value)
    if m:
        parsed = _safe_date(int(m.group(4)), int(m.group(5)), int(m.group(6)))
        if parsed is not None:
            return parsed

    m = RE_WEEKLY_SAME_YEAR.search(value)
    if m:
        parsed = _safe_date(int(m.group(1)), int(m.group(4)), int(m.group(5)))
        if parsed is not None:
            return parsed

    m = RE_COMPACT_DATE.search(value)
    if m:
        parsed = _safe_date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        if parsed is not None:
            return parsed

    return None


def _resolve_report_date(file_names: list[str], report_date: str | None = None) -> date | None:
    if report_date:
        parsed = _parse_date_candidate(report_date)
        if parsed is not None:
            return parsed
    for name in file_names:
        parsed = _parse_date_candidate(name)
        if parsed is not None:
            return parsed
    return None


def is_netmgmt_report_file(file_name: str) -> bool:
    stem = Path(file_name).stem
    upper = stem.upper()
    if any(tag in stem for tag in ("网管1", "网管2", "网管3")):
        return True
    if any(tag in upper for tag in ("NETMGMT1", "NETMGMT2", "NETMGMT3")):
        return True
    return bool(RE_NM_SHORT_PREFIX.match(upper))


def email_group_key(file_name: str, recipients: list[str]) -> str:
    """邮件分组键：仅网管 1/2/3 同收件人合并为一封，其余报告均按单文件独立成封。"""
    recipients_key = ",".join(sorted(recipients))
    if is_netmgmt_report_file(file_name):
        return f"netmgmt|{recipients_key}"
    return f"file|{file_name}|{recipients_key}"


def _extract_system_short(file_name: str) -> str:
    if is_netmgmt_report_file(file_name):
        return "网管"
    if "西藏移动5GToB" in file_name or "5GTOB" in file_name.upper():
        return "西藏5GToB月"
    if file_name.startswith("TOC"):
        return "TOC"
    if file_name.startswith("TOB") and "周巡检" in file_name:
        return "TOB周"
    if file_name.startswith("TOB"):
        return "TOB"
    if file_name.startswith("GPRS"):
        return "GPRS"
    if "短信" in file_name:
        return "短信"
    if "软交换" in file_name:
        return "软交换"
    if "智能网" in file_name:
        return "智能网"

    stem = Path(file_name).stem
    cleaned = stem
    for pattern in (RE_WEEKLY_CROSS_YEAR, RE_WEEKLY_SAME_YEAR, RE_ISO_DATE, RE_COMPACT_DATE):
        cleaned = pattern.sub("", cleaned)
    cleaned = RE_REPORT_TAIL.sub("", cleaned.strip()).strip(" -_")
    if cleaned:
        if "周巡检" in file_name and not cleaned.endswith("周"):
            cleaned = f"{cleaned}周"
        elif "月巡检" in file_name and not cleaned.endswith("月"):
            cleaned = f"{cleaned}月"
    return cleaned


def build_email_subject(file_names: list[str], report_date: str | None = None) -> str:
    if not file_names:
        return "巡检报告"

    resolved_date = _resolve_report_date(file_names, report_date)
    iso_date = resolved_date.strftime("%Y-%m-%d") if resolved_date else ""
    shorts = list(dict.fromkeys(s for s in (_extract_system_short(name) for name in file_names) if s))

    if shorts:
        system_label = "/".join(shorts)
        return f"{iso_date} {system_label}巡检报告" if iso_date else f"{system_label}巡检报告"

    return f"{iso_date} 巡检报告" if iso_date else Path(file_names[0]).stem


def render_email_body_template(template: str, target_date: date) -> str:
    """安全渲染邮件正文模板：仅替换白名单日期占位符，未知花括号原样保留不抛异常。"""
    replacements = {
        "{YYYY-MM-DD}": target_date.strftime("%Y-%m-%d"),
        "{YYYY}": f"{target_date.year:04d}",
        "{MM}": f"{target_date.month:02d}",
        "{M}": str(target_date.month),
        "{DD}": f"{target_date.day:02d}",
        "{D}": str(target_date.day),
    }
    result = template
    for token, value in replacements.items():
        result = result.replace(token, value)
    return result


def build_email_body(
    file_names: list[str],
    report_date: str | None = None,
    template: str | None = None,
) -> str:
    resolved_date = _resolve_report_date(file_names, report_date) or now_local().date()
    effective_template = (
        template.strip()
        if isinstance(template, str) and template.strip()
        else get_effective_email_body_template()
    )
    return render_email_body_template(effective_template, resolved_date)


def suggested_recipients_for_file(file_name: str) -> list[str]:
    """该报告允许的收件人集合。

    这同时是发信端点的白名单来源：客户端提交的收件人必须是它的子集，
    否则 403。前端的建议值也来自这里，两侧共用一份配置。
    """
    overrides = get_all_recipient_overrides()
    recipients = get_system_recipients_for_file(config.config_path, file_name, overrides=overrides)
    return [addr for addr in recipients if is_valid_email(addr)]
