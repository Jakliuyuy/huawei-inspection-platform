from __future__ import annotations

import json
import pickle
import re
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence

from docx import Document

from core import docx_engine as engine
from core.log_layout import iter_system_logs, resolve_system_log_dir

RE_IP = re.compile(r"(\d+\.\d+\.\d+\.[1-9]\d*)")
RE_DATE = re.compile(r"\d{4}[-]?\d{2}[-]?\d{2}|\d{2}月\d{2}日")
# 只认行首的提示符形态，避免抓到正文里的 <...> 垃圾串
RE_PROMPT_HOST = re.compile(r"^(?:HRP_[MS])?<([^<>\s]+)>", re.M)
ROOM_ENV_LABEL = "机房电源、空调、温湿度检查"
ROOM_ENV_ALARM_KEYWORDS = (
    "power",
    "pwr",
    "fan",
    "temperature",
    "humid",
    "humidity",
    "environment",
    "电源",
    "风扇",
    "温度",
    "湿度",
    "环境",
)
ROOM_ENV_EN_PATTERNS = tuple(
    re.compile(pattern, re.I)
    for pattern in (
        r"\bpower\b",
        r"\bpwr\d*\b",
        r"\bfan\d*\b",
        r"\btemperature\b",
        r"\bhumid(?:ity)?\b",
        r"\benvironment\b",
    )
)
ROOM_ENV_BAD_KEYWORDS = (
    "critical",
    "major",
    "minor",
    "fault",
    "abnormal",
    "absent",
    "unregistered",
    "shutdown",
    "failed",
    "failure",
    "off",
    "not present",
    "lost",
    "异常",
    "故障",
    "关闭",
    "离线",
)
GPRS_CONTACT_LINES = (
    "维护人员 :苗向-18338289920",
    "负责人员-对接人员:费泽庆",
    "李诚-13648914080",
)
GPRS_CONTACT_MARKERS = {
    "维护人员",
    "维护人员 :苗向-18338289920",
    "杜康-19713769776",
    "负责人员-对接人员",
    "负责人员-对接人员:费泽庆",
    "费泽庆",
    "李诚-13648914080",
}
# 月巡检报告文件名里 display_name 与日期之间的固定后缀（单一真相，预览与生成共用）
MONTHLY_REPORT_NAME_SUFFIX = " 交换机设备月巡检报告"


def _parse_iso_date(target_date: str) -> date | None:
    try:
        return datetime.strptime(str(target_date).strip(), "%Y-%m-%d").date()
    except (TypeError, ValueError):
        return None


def is_friday_date(target_date: str) -> bool:
    """判断 YYYY-MM-DD 格式的报告日期是否为周五。"""
    parsed = _parse_iso_date(target_date)
    return parsed is not None and parsed.weekday() == 4


def weekly_date_range(target_date: str) -> str:
    """计算周五对应的周一至周五自然日期区间（月日不补零）。

    - 同年（含跨月）：如 2026-09-04（周一 8.31）-> '2026-8.31-9.4'
    - 同月：如 2026-09-11（周一 9.7）-> '2026-9.7-9.11'
    - 跨年：如 2026-01-02（周一 2025.12.29）-> '2025.12.29-2026.1.2'
    """
    friday = _parse_iso_date(target_date)
    if friday is None:
        raise ValueError(f"无效的报告日期: {target_date}")
    monday = friday - timedelta(days=4)
    if monday.year == friday.year:
        return f"{friday.year}-{monday.month}.{monday.day}-{friday.month}.{friday.day}"
    return (
        f"{monday.year}.{monday.month}.{monday.day}"
        f"-{friday.year}.{friday.month}.{friday.day}"
    )


def report_file_name(sys_key: str, sys_info: dict, target_date: str) -> str:
    """报告文件名。预览里 {date} 由前端替换，真相只在这一个函数。"""
    stem = sys_key if sys_info.get("is_english_name") else sys_info["display_name"]
    if sys_info.get("monthly"):
        return f"{stem}{MONTHLY_REPORT_NAME_SUFFIX}{target_date}.docx"
    return f"{stem}{target_date}日巡检报告.docx"


def tob_weekly_report_file_name(sys_key: str, sys_info: dict, target_date: str) -> str | None:
    """每周五 TOB 额外生成的周巡检报告文件名；不满足条件返回 None。"""
    if sys_key != "TOB" or sys_info.get("monthly") or not is_friday_date(target_date):
        return None
    stem = sys_key if sys_info.get("is_english_name") else sys_info["display_name"]
    return f"{stem}{weekly_date_range(target_date)}周巡检报告.docx"


def report_file_names(sys_key: str, sys_info: dict, target_date: str) -> list[str]:
    """该系统在指定日期预期产出的全部报告文件名。"""
    names = [report_file_name(sys_key, sys_info, target_date)]
    weekly_name = tob_weekly_report_file_name(sys_key, sys_info, target_date)
    if weekly_name:
        names.append(weekly_name)
    return names


@dataclass
class ReportPaths:
    root: Path
    config_path: Path
    logs_base: Path
    templates_dir: Path
    output_base: Path


@dataclass
class GenerationSummary:
    target_date: str
    log_root: str
    output_dir: str
    generated_files: list[str]
    audit_lines: list[str]


class LogObject:
    def __init__(self, path: Path, all_config: dict):
        self.filename = path.name
        self.read_error = ""
        self.text = self._read_safe(path)
        self.sections = engine.parse_sections(self.text)
        self.norm_cache = {engine.normalize(cmd): cmd for cmd in self.sections}

        prompts = [name.strip() for name in RE_PROMPT_HOST.findall(self.text) if name.strip()]
        self.real_hostname = Counter(prompts).most_common(1)[0][0] if prompts else ""

        ips_in_name = RE_IP.findall(self.filename)
        self.filename_ip = next(
            (ip for ip in ips_in_name if not ip.startswith(("127.", "0.", "1.23.", "1.3."))),
            "",
        )
        self.content_ips = set(RE_IP.findall(self.text))

        stem = path.stem
        parts = stem.split("_")
        prefix = parts[0].upper() if parts else ""
        is_sys_prefix = any(key.upper() in prefix for key in list(all_config.keys()) + ["NETMGMT", "NM", "SMS", "GPRS", "CONFIG"])
        self.file_subject = (parts[1] if len(parts) >= 2 and is_sys_prefix else parts[0]).lower()

    def _read_safe(self, path: Path) -> str:
        for encoding in ("utf-8", "gbk", "gb18030"):
            try:
                return path.read_text(encoding=encoding)
            except UnicodeDecodeError:
                continue
            except OSError as error:
                self.read_error = str(error)
                return ""
        try:
            return path.read_text(encoding="utf-8", errors="ignore")
        except OSError as error:
            self.read_error = str(error)
            return ""


def default_paths(root: Path | None = None) -> ReportPaths:
    if root is None:
        root = Path(__file__).resolve().parents[1]
    return ReportPaths(
        root=root,
        config_path=root / "config" / "report.json",
        logs_base=root / "Logs_待处理",
        templates_dir=root / "assets" / "templates",
        output_base=root / "巡检报告",
    )


def load_config(config_path: Path) -> dict:
    with config_path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def find_latest_log_dir(logs_base: Path) -> Path:
    date_dirs = sorted(path for path in logs_base.iterdir() if path.is_dir() and "-" in path.name)
    if not date_dirs:
        raise FileNotFoundError(f"未在 {logs_base} 发现日期目录")
    return date_dirs[-1]


def find_section_output(sections: dict[str, str], cache: dict[str, str], *keywords: str) -> str:
    for command, output in sections.items():
        normalized = cache.get(engine.normalize(command), command)
        target = engine.normalize(normalized)
        if all(engine.normalize(keyword) in target for keyword in keywords):
            return output
    return ""


def resolve_room_environment_status(log: LogObject) -> str:
    device_output = find_section_output(log.sections, log.norm_cache, "device")
    logbuffer_output = find_section_output(log.sections, log.norm_cache, "logbuffer")
    device_text = device_output.lower()
    logbuffer_text = logbuffer_output.lower()

    if not device_output and not logbuffer_output:
        return "未采集到相关日志，请人工核查。"

    device_has_good_signal = False
    device_bad_lines: list[str] = []
    if device_output:
        if "alarm" in device_text:
            bad_words = ("critical", "major", "minor", "abnormal", "fault")
            device_has_good_signal = "normal" in device_text and not any(bad in device_text for bad in bad_words)
        else:
            bad_words = ("fault", "abnormal", "absent", "unregistered")
            lines = [line.strip().lower() for line in device_output.splitlines() if line.strip()]
            device_has_good_signal = bool(lines) and all(
                not any(bad in line for bad in bad_words)
                for line in lines
                if line[:1].isdigit()
            )
        if not device_has_good_signal:
            for line in device_output.splitlines():
                if not any(bad in line.lower() for bad in bad_words):
                    continue
                device_bad_lines.append(re.sub(r"\s+", " ", line.strip()))
                if len(device_bad_lines) >= 2:
                    break

    abnormal_hits: list[str] = []
    for line in logbuffer_output.splitlines():
        normalized_line = line.lower()
        has_env_keyword = any(keyword in normalized_line for keyword in ROOM_ENV_ALARM_KEYWORDS) or any(
            pattern.search(line) for pattern in ROOM_ENV_EN_PATTERNS
        )
        if not has_env_keyword:
            continue
        if any(bad in normalized_line for bad in ROOM_ENV_BAD_KEYWORDS):
            abnormal_hits.append(line.strip())
            if len(abnormal_hits) >= 2:
                break

    if abnormal_hits:
        return "；".join(abnormal_hits)
    if device_output and not device_has_good_signal:
        if device_bad_lines:
            return "设备状态异常：" + "；".join(device_bad_lines) + "，请人工核查。"
        return "设备状态异常，请人工核查。"
    return "正常。"


def safe_update_paragraph(paragraph, new_text: str) -> None:
    if not paragraph.runs:
        paragraph.text = str(new_text)
        return
    paragraph.runs[0].text = str(new_text)
    for run in paragraph.runs[1:]:
        run.text = ""


def remove_paragraph(paragraph) -> None:
    element = paragraph._element
    parent = element.getparent()
    if parent is not None:
        parent.remove(element)


def ensure_gprs_contacts(doc: Document) -> None:
    paragraphs = list(doc.paragraphs)
    anchor_index = next((index for index, p in enumerate(paragraphs) if p.text.strip() == "维护人员"), None)

    if anchor_index is None:
        return

    safe_update_paragraph(paragraphs[anchor_index], GPRS_CONTACT_LINES[0])

    current_index = anchor_index + 1
    for line in GPRS_CONTACT_LINES[1:]:
        while current_index < len(paragraphs) and not paragraphs[current_index].text.strip():
            current_index += 1
        if current_index < len(paragraphs):
            safe_update_paragraph(paragraphs[current_index], line)
            current_index += 1
        else:
            doc.add_paragraph(line)

    removable: list = []
    while current_index < len(paragraphs):
        text = paragraphs[current_index].text.strip()
        if not text:
            break
        if text not in GPRS_CONTACT_MARKERS:
            break
        removable.append(paragraphs[current_index])
        current_index += 1

    for paragraph in removable:
        remove_paragraph(paragraph)


def fill_gprs_contact_rows(table) -> None:
    for row in table.rows:
        cells = row.cells
        if not cells:
            continue
        labels = [cell.text.strip() for cell in cells]
        for index, label in enumerate(labels):
            if "维护人员" in label:
                target_index = min(index + 1, len(cells) - 1)
                engine.set_cell_text(cells[target_index], "苗向-18338289920")
                break
            if "负责人员-对接人员" in label or ("负责人员" in label and "对接人员" in label):
                target_index = min(index + 1, len(cells) - 1)
                engine.set_cell_text(cells[target_index], "费泽庆\n李诚-13648914080")
                break


def is_gprs_contact_row(cells) -> bool:
    for cell in cells:
        text = cell.text.strip()
        if "维护人员" in text:
            return True
        if "负责人员-对接人员" in text or ("负责人员" in text and "对接人员" in text):
            return True
    return False


def find_match(log_pool: list[LogObject], target_ip: str, template_host: str, config_host: str) -> tuple[LogObject | None, str]:
    template_host = template_host.lower()
    config_host = config_host.lower()

    if target_ip:
        for index, log in enumerate(log_pool):
            if target_ip == log.filename_ip:
                return log_pool.pop(index), f"文件同IP({target_ip})"

    for target in (config_host, template_host):
        if not target or len(target) < 3:
            continue
        for index, log in enumerate(log_pool):
            if target == log.real_hostname.lower():
                return log_pool.pop(index), f"设备名全等({log.real_hostname})"

    for target in (config_host, template_host):
        if not target or len(target) < 3:
            continue
        for index, log in enumerate(log_pool):
            subject = log.file_subject
            if target == subject or (target in subject and target[-3:] == subject[-3:]) or (subject in target and subject[-3:] == target[-3:]):
                return log_pool.pop(index), f"业务代号({log.file_subject})"

    if target_ip:
        for index, log in enumerate(log_pool):
            if target_ip in log.content_ips:
                return log_pool.pop(index), f"日志内容IP({target_ip})"

    return None, ""


def fill_monthly_device_tables(doc, sys_info, log_pool, audit_lines, sys_key: str) -> None:
    """月巡检报告（西藏移动5GToB（华为））专用填充。

    模板布局：信息表（无 设备名称 列）跳过；每台设备一张表，表头行形如
    [设备型号, CE8861, 设备名称, <host>, 设备IP, <ip>]，数据行形如
    [巡检类别, 巡检项, 巡检命令, <巡检结果>, 正常, 正常]。
    """
    for index, table in enumerate(doc.tables, 1):
        if not table.rows:
            continue
        header_cells = table.rows[0].cells
        header_texts = [cell.text.strip() for cell in header_cells]
        if "设备名称" not in header_texts:
            continue

        target_ip = ""
        template_host = ""
        for i, cell in enumerate(header_cells):
            label = cell.text.strip()
            if label not in ("设备名称", "设备IP") or i + 1 >= len(header_cells):
                continue
            value = header_cells[i + 1].text.strip()
            if label == "设备名称":
                template_host = value
            else:
                target_ip = value

        config_host = sys_info.get("hosts", {}).get(str(index), "")
        log, reason = find_match(log_pool, target_ip, template_host, config_host)
        if not log:
            audit_lines.append(f"× [{index:02d}] 匹配失败 (IP:{target_ip}, Host:{template_host or config_host})")
            continue
        audit_lines.append(f"√ [{index:02d}] 命中 {log.filename} via {reason}")

        for row in table.rows[2:]:
            cells = row.cells
            if len(cells) < 4:
                continue
            wanted = cells[2].text.strip() or cells[1].text.strip()
            if not wanted:
                continue
            engine.set_cell_text(
                cells[3],
                engine.select_command_output(
                    log.sections,
                    wanted,
                    log.norm_cache,
                    system_key=sys_key,
                    template_host=template_host,
                    target_ip=target_ip,
                ),
            )


def process_system(
    sys_key: str,
    sys_info: dict,
    log_root: Path,
    output_dir: Path,
    target_date: str,
    all_configs: dict,
    templates_dir: Path,
) -> tuple[list[str], list[str]]:
    audit_lines = [f"\n=== {sys_info['display_name']} ==="]
    generated_files: list[str] = []
    log_dir = resolve_system_log_dir(log_root, sys_key)
    if log_dir is None:
        return audit_lines, generated_files

    log_pool: list[LogObject] = []
    for path in iter_system_logs(log_dir):
        try:
            log_object = LogObject(path, all_configs)
        except Exception as error:
            audit_lines.append(f"× 日志解析失败 {path.name}: {error}")
            continue
        if log_object.read_error:
            audit_lines.append(f"× 日志读取失败 {path.name}: {log_object.read_error}")
        log_pool.append(log_object)

    template_file = templates_dir / sys_info["template"]
    if not template_file.exists():
        return [f"× {sys_key}: 找不到模板 {template_file.name}"], generated_files

    doc = Document(template_file)
    for paragraph in doc.paragraphs:
        text = paragraph.text.strip()
        if sys_info.get("is_dual_title") and "网管网络设备" in text:
            safe_update_paragraph(paragraph, sys_info["display_name"])
        elif "日巡检报告" in text:
            safe_update_paragraph(paragraph, f"{sys_info['display_name']}{target_date}日巡检报告")
        elif RE_DATE.search(text):
            safe_update_paragraph(paragraph, RE_DATE.sub(target_date, text))
        elif sys_key == "5GTob月巡检" and "月巡检报告" in text:
            safe_update_paragraph(paragraph, f"{text}{target_date}")

    dynamic_devices = {
        device.get("table_index"): device
        for device in sys_info.get("devices", [])
        if isinstance(device.get("table_index"), int)
    }

    if sys_key == "5GTob月巡检" and not dynamic_devices:
        fill_monthly_device_tables(doc, sys_info, log_pool, audit_lines, sys_key)
        file_name = report_file_name(sys_key, sys_info, target_date)
        output_path = output_dir / file_name
        try:
            doc.save(output_path)
        except OSError as error:
            audit_lines.append(f"× {sys_key}: 报告保存失败 {file_name} ({error})")
            return audit_lines, generated_files
        generated_files.append(str(output_path))
        return audit_lines, generated_files

    for index, table in enumerate(doc.tables, 1):
        dynamic_device = dynamic_devices.get(index - 1) if dynamic_devices else None
        if dynamic_devices and dynamic_device is None:
            continue

        if sys_key == "GPRS":
            fill_gprs_contact_rows(table)

        target_ip = str(dynamic_device.get("ip", "")) if dynamic_device else ""
        template_host = str(dynamic_device.get("name", "")) if dynamic_device else ""
        if not dynamic_device:
            for row in table.rows[:2]:
                for cell in row.cells:
                    match = RE_IP.search(cell.text)
                    if match:
                        target_ip = match.group(1)
                    if any(keyword in cell.text for keyword in ["型号", "名称", "设备"]):
                        parts = re.split(r"[:：]", cell.text)
                        template_host = parts[1].strip() if len(parts) > 1 else ""

        config_host = template_host if dynamic_device else sys_info.get("hosts", {}).get(str(index), "")
        log, reason = find_match(log_pool, target_ip, template_host, config_host)
        if not log:
            audit_lines.append(f"× [{index:02d}] 匹配失败 (IP:{target_ip}, Host:{template_host or config_host})")
            continue

        audit_lines.append(f"√ [{index:02d}] 命中 {log.filename} via {reason}")
        if dynamic_device:
            for command in dynamic_device.get("commands", []):
                mapping = command.get("result_cell", {})
                row_number, column_number = mapping.get("row"), mapping.get("column")
                if mapping.get("table") != index - 1:
                    continue
                if not isinstance(row_number, int) or not isinstance(column_number, int):
                    continue
                if row_number >= len(table.rows) or column_number >= len(table.rows[row_number].cells):
                    continue
                engine.set_cell_text(
                    table.rows[row_number].cells[column_number],
                    engine.select_command_output(
                        log.sections,
                        str(command.get("command", "")),
                        log.norm_cache,
                        system_key=sys_key,
                        template_host=template_host,
                        target_ip=target_ip,
                    ),
                )
        else:
            for row_index, row in enumerate(table.rows):
                cells = row.cells
                if sys_key == "GPRS" and is_gprs_contact_row(cells):
                    fill_gprs_contact_rows(table)
                    continue
                if row_index == 1:
                    for cell in cells:
                        if "IP" in cell.text.upper():
                            match = RE_IP.search(cell.text)
                            resolved_ip = match.group(1) if match and not match.group(1).startswith("127.") else log.filename_ip
                            engine.set_cell_text(cell, f"IP: {resolved_ip or '待补充'}")
                        elif RE_DATE.search(cell.text) or cell.text.strip().isdigit():
                            engine.set_cell_text(cell, target_date.replace("-", ""))
                elif row_index == 2:
                    for cell in cells[1:]:
                        if not cell.text.strip() or cell.text in ["杜康", "刘关雷", "苗向"]:
                            engine.set_cell_text(cell, "苗向")
                elif row_index >= 4 and len(cells) >= 3:
                    wanted = cells[1].text.strip()
                    if wanted:
                        if ROOM_ENV_LABEL in wanted:
                            engine.set_cell_text(cells[2], resolve_room_environment_status(log))
                        else:
                            engine.set_cell_text(
                                cells[2],
                                engine.select_command_output(
                                    log.sections,
                                    wanted,
                                    log.norm_cache,
                                    system_key=sys_key,
                                    template_host=template_host or config_host,
                                    target_ip=target_ip,
                                ),
                            )

        if sys_key == "GPRS":
            fill_gprs_contact_rows(table)

        for rule in sys_info.get("non_command_rules", []):
            mapping = rule.get("result_cell", {})
            if mapping.get("table") != index - 1:
                continue
            row_number, column_number = mapping.get("row"), mapping.get("column")
            if not isinstance(row_number, int) or not isinstance(column_number, int):
                continue
            if row_number >= len(table.rows) or column_number >= len(table.rows[row_number].cells):
                continue
            mode = rule.get("mode", "preserve")
            target_cell = table.rows[row_number].cells[column_number]
            if mode == "fixed":
                engine.set_cell_text(target_cell, str(rule.get("value", "")))
            elif mode == "manual":
                engine.set_cell_text(target_cell, "待人工填写")
            elif mode == "derived":
                source_command = str(rule.get("source_command", ""))
                engine.set_cell_text(
                    target_cell,
                    engine.select_command_output(
                        log.sections,
                        source_command,
                        log.norm_cache,
                        system_key=sys_key,
                        template_host=template_host or config_host,
                        target_ip=target_ip,
                    ),
                )

    if sys_key == "GPRS":
        ensure_gprs_contacts(doc)

    file_name = report_file_name(sys_key, sys_info, target_date)
    output_path = output_dir / file_name
    try:
        doc.save(output_path)
    except OSError as error:
        audit_lines.append(f"× {sys_key}: 报告保存失败 {file_name} ({error})")
        return audit_lines, generated_files
    generated_files.append(str(output_path))

    weekly_file_name = tob_weekly_report_file_name(sys_key, sys_info, target_date)
    if weekly_file_name:
        weekly_range = weekly_date_range(target_date)
        weekly_title = f"{sys_info['display_name']}{weekly_range}周巡检报告"
        for paragraph in doc.paragraphs:
            if "日巡检报告" in paragraph.text.strip():
                safe_update_paragraph(paragraph, weekly_title)
        weekly_output_path = output_dir / weekly_file_name
        try:
            doc.save(weekly_output_path)
        except OSError as error:
            audit_lines.append(f"× {sys_key}: 周巡检报告保存失败 {weekly_file_name} ({error})")
        else:
            generated_files.append(str(weekly_output_path))

    return audit_lines, generated_files


def generate_reports(
    *,
    paths: ReportPaths,
    log_root: Path | None = None,
    target_date: str | None = None,
    output_dir: Path | None = None,
    max_workers: int | None = None,
    only_systems: Sequence[str] | None = None,
    progress_callback: Callable[[int, int, str, dict], None] | None = None,
) -> GenerationSummary:
    configs = load_config(paths.config_path)
    log_root = log_root or find_latest_log_dir(paths.logs_base)
    target_date = target_date or datetime.now().strftime("%Y-%m-%d")
    output_dir = output_dir or (paths.output_base / target_date)
    output_dir.mkdir(parents=True, exist_ok=True)

    # 只收窄"要生成哪些系统"，all_configs 始终传全量：configs 会一路传到
    # LogObject.__init__，参与解析日志文件名（见下方 is_sys_prefix），
    # 传子集会改变匹配结果。回归测试 test_selective_generation_matches_full_run
    # 锁死了这一点。
    if only_systems:
        unknown = sorted(set(only_systems) - set(configs))
        if unknown:
            raise ValueError(f"未知的系统: {', '.join(unknown)}")
        selected = {key: value for key, value in configs.items() if key in set(only_systems)}
    else:
        selected = configs

    all_audit: list[str] = []
    generated_files: list[str] = []
    total_systems = len(selected)
    worker_count = max_workers or min(4, max(1, len(selected)))
    if worker_count <= 1:
        for completed_count, (key, value) in enumerate(selected.items(), 1):
            audit_lines, files = process_system(key, value, log_root, output_dir, target_date, configs, paths.templates_dir)
            all_audit.extend(audit_lines)
            generated_files.extend(files)
            if progress_callback is not None:
                progress_callback(completed_count, total_systems, key, value)
    else:
        # 单个系统的失败由 per-future 兜底，这里只处理进程池本身不可用的情况
        handled_keys: set[str] = set()
        try:
            with ProcessPoolExecutor(max_workers=worker_count) as executor:
                futures = {
                    executor.submit(process_system, key, value, log_root, output_dir, target_date, configs, paths.templates_dir): key
                    for key, value in selected.items()
                }
                for future in as_completed(futures):
                    key = futures[future]
                    try:
                        audit_lines, files = future.result()
                    except BrokenProcessPool:
                        continue
                    except Exception as error:
                        all_audit.append(f"× {key}: 生成失败 ({error})")
                    else:
                        all_audit.extend(audit_lines)
                        generated_files.extend(files)
                    handled_keys.add(key)
                    if progress_callback is not None:
                        progress_callback(len(handled_keys), total_systems, key, selected[key])
        except (OSError, BrokenProcessPool, pickle.PickleError) as error:
            all_audit.append(f"× 进程池不可用，转为串行生成 ({error})")

        for key, value in selected.items():
            if key in handled_keys:
                continue
            try:
                audit_lines, files = process_system(key, value, log_root, output_dir, target_date, configs, paths.templates_dir)
            except Exception as error:
                all_audit.append(f"× {key}: 生成失败 ({error})")
            else:
                all_audit.extend(audit_lines)
                generated_files.extend(files)
            handled_keys.add(key)
            if progress_callback is not None:
                progress_callback(len(handled_keys), total_systems, key, value)

    try:
        (output_dir / "audit_matching_result.txt").write_text("\n".join(all_audit), encoding="utf-8")
    except OSError:
        pass
    return GenerationSummary(
        target_date=target_date,
        log_root=str(log_root),
        output_dir=str(output_dir),
        generated_files=generated_files,
        audit_lines=all_audit,
    )


RE_AUDIT_HEADER = re.compile(r"^===\s*(.+?)\s*===$")
RE_AUDIT_MATCHED = re.compile(r"^√\s*\[(\d+)\]\s*命中\s+(.+?)\s+via\s+(.+)$")
RE_AUDIT_FAILED = re.compile(r"^×\s*\[(\d+)\]\s*匹配失败\s*\(IP:(.*?),\s*Host:(.*?)\)\s*$")
RE_AUDIT_LOG_ERR = re.compile(r"^×\s*(日志(?:解析|读取)失败)\s+(\S+?)\s*:\s*(.+)$")
RE_AUDIT_SYS_ERR = re.compile(r"^×\s*([^:\[\s]+)\s*:\s*(.+)$")
RE_VIA_PAREN = re.compile(r"^(.*?)\((.*)\)$")
RE_TRAIL_STAMP_OR_IP = re.compile(
    r"(?:[_-](?:\d{4}[-]?\d{2}[-]?\d{2}|\d{6,14}|\d+\.\d+\.\d+\.\d+))+$"
)


def build_audit_lookup_configs(
    base_configs: dict[str, Any] | None = None,
    locked_versions: Sequence[dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    """合并固定 report.json 配置与动态 locked_versions 快照，供审计反查设备名与中文系统名。"""
    merged: dict[str, dict[str, Any]] = {}
    if base_configs:
        for sys_key, info in base_configs.items():
            if isinstance(info, dict):
                merged[str(sys_key)] = {
                    **info,
                    "hosts": dict(info.get("hosts") or {}),
                }

    for item in locked_versions or []:
        if not isinstance(item, dict):
            continue
        snapshot = item.get("config") if isinstance(item.get("config"), dict) else item
        sys_key = str(item.get("system_key") or snapshot.get("system_key") or "").strip()
        if not sys_key:
            continue
        existing = merged.get(sys_key, {})
        display_name = str(
            item.get("display_name")
            or snapshot.get("display_name")
            or existing.get("display_name")
            or sys_key
        )
        devices = snapshot.get("devices") if isinstance(snapshot.get("devices"), list) else []
        hosts: dict[str, str] = {}
        device_ips: dict[str, str] = {}

        for device in devices:
            if not isinstance(device, dict):
                continue
            name = str(device.get("name", "")).strip()
            ip = str(device.get("ip", "")).strip()
            order = device.get("order")
            if isinstance(order, int):
                if name:
                    hosts[str(order)] = name
                if ip:
                    device_ips[str(order)] = ip

        for device in devices:
            if not isinstance(device, dict):
                continue
            name = str(device.get("name", "")).strip()
            ip = str(device.get("ip", "")).strip()
            table_idx = device.get("table_index")
            if isinstance(table_idx, int):
                slot_key = str(table_idx + 1)
                if name:
                    hosts[slot_key] = name
                if ip:
                    device_ips[slot_key] = ip

        merged[sys_key] = {
            **existing,
            "display_name": display_name,
            "hosts": hosts or dict(existing.get("hosts") or {}),
            "device_ips": device_ips,
            "devices": devices,
            "monthly": bool(snapshot.get("monthly", existing.get("monthly", False))),
            "is_english_name": bool(
                snapshot.get("is_english_name", existing.get("is_english_name", False))
            ),
        }

    return merged


def _extract_filename_ip(filename: str) -> str:
    ips = RE_IP.findall(filename)
    return next(
        (ip for ip in ips if not ip.startswith(("127.", "0.", "1.23.", "1.3."))),
        "",
    )


def _infer_host_from_log_filename(filename: str, sys_key: str) -> str:
    stem = Path(filename).stem
    for prefix in (f"{sys_key}_", f"{sys_key.replace('NM', 'NetMgmt')}_", "Config_", "CONFIG_"):
        if prefix and stem.upper().startswith(prefix.upper()):
            stem = stem[len(prefix) :]
            break
    cleaned = RE_TRAIL_STAMP_OR_IP.sub("", stem).strip("_- ")
    return cleaned


def parse_audit_lines(
    lines: Iterable[str],
    configs: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """将 audit_matching_result.txt 行序列解析为结构化 SystemAuditGroup 列表。"""
    lookup = configs or {}
    display_to_key: dict[str, str] = {}
    for sys_key, info in lookup.items():
        display_to_key[str(sys_key)] = str(sys_key)
        if isinstance(info, dict):
            display_name = str(info.get("display_name", "")).strip()
            if display_name:
                display_to_key.setdefault(display_name, str(sys_key))

    groups: list[dict[str, Any]] = []
    group_by_key: dict[str, dict[str, Any]] = {}
    current_group: dict[str, Any] | None = None

    def _ensure_group(sys_key: str, display_name: str) -> dict[str, Any]:
        existing = group_by_key.get(sys_key)
        if existing is not None:
            return existing
        group: dict[str, Any] = {
            "system_key": sys_key,
            "display_name": display_name,
            "matched_count": 0,
            "failed_count": 0,
            "items": [],
        }
        group_by_key[sys_key] = group
        groups.append(group)
        return group

    line_iter = lines.splitlines() if isinstance(lines, str) else lines
    for raw_line in line_iter:
        stripped = str(raw_line).strip()
        if not stripped:
            continue

        header_match = RE_AUDIT_HEADER.match(stripped)
        if header_match:
            title = header_match.group(1).strip()
            sys_key = display_to_key.get(title, title)
            info = lookup.get(sys_key) if isinstance(lookup.get(sys_key), dict) else {}
            display_name = str(info.get("display_name") or title)
            current_group = _ensure_group(sys_key, display_name)
            continue

        matched_match = RE_AUDIT_MATCHED.match(stripped)
        if matched_match:
            if current_group is None:
                current_group = _ensure_group("unknown", "未归属系统")
            sys_key = current_group["system_key"]
            sys_info = lookup.get(sys_key) if isinstance(lookup.get(sys_key), dict) else {}
            hosts_map = sys_info.get("hosts") or {}
            ips_map = sys_info.get("device_ips") or {}

            index = int(matched_match.group(1))
            log_file = matched_match.group(2).strip()
            via = matched_match.group(3).strip()

            configured_host = str(hosts_map.get(str(index), "")).strip()
            configured_ip = str(ips_map.get(str(index), "")).strip()

            via_ip = ""
            via_host = ""
            via_paren = RE_VIA_PAREN.match(via)
            if via_paren:
                via_kind = via_paren.group(1).strip()
                via_arg = via_paren.group(2).strip()
                if "IP" in via_kind.upper():
                    via_ip = via_arg
                elif "设备名" in via_kind:
                    via_host = via_arg

            ip = via_ip or _extract_filename_ip(log_file) or configured_ip
            host = (
                configured_host
                or via_host
                or _infer_host_from_log_filename(log_file, sys_key)
            )
            template_host = via_host if (via_host and via_host != host) else ""

            current_group["items"].append(
                {
                    "index": index,
                    "ok": True,
                    "status": "matched",
                    "ip": ip,
                    "host": host,
                    "template_host": template_host,
                    "log_file": log_file,
                    "via": via,
                    "raw": stripped,
                }
            )
            current_group["matched_count"] += 1
            continue

        failed_match = RE_AUDIT_FAILED.match(stripped)
        if failed_match:
            if current_group is None:
                current_group = _ensure_group("unknown", "未归属系统")
            sys_key = current_group["system_key"]
            sys_info = lookup.get(sys_key) if isinstance(lookup.get(sys_key), dict) else {}
            hosts_map = sys_info.get("hosts") or {}
            ips_map = sys_info.get("device_ips") or {}

            index = int(failed_match.group(1))
            raw_ip = failed_match.group(2).strip()
            raw_host = failed_match.group(3).strip()
            configured_host = str(hosts_map.get(str(index), "")).strip()
            configured_ip = str(ips_map.get(str(index), "")).strip()

            current_group["items"].append(
                {
                    "index": index,
                    "ok": False,
                    "status": "failed",
                    "ip": raw_ip or configured_ip,
                    "host": configured_host or raw_host,
                    "template_host": raw_host,
                    "log_file": "",
                    "via": "",
                    "raw": stripped,
                }
            )
            current_group["failed_count"] += 1
            continue

        log_err_match = RE_AUDIT_LOG_ERR.match(stripped)
        if log_err_match:
            if current_group is None:
                current_group = _ensure_group("unknown", "未归属系统")
            err_kind = log_err_match.group(1).strip()
            log_file = log_err_match.group(2).strip()
            err_detail = log_err_match.group(3).strip()
            current_group["items"].append(
                {
                    "index": 0,
                    "ok": False,
                    "status": "error",
                    "ip": _extract_filename_ip(log_file),
                    "host": _infer_host_from_log_filename(log_file, current_group["system_key"]),
                    "template_host": "",
                    "log_file": log_file,
                    "via": f"{err_kind}: {err_detail}",
                    "raw": stripped,
                }
            )
            current_group["failed_count"] += 1
            continue

        sys_err_match = RE_AUDIT_SYS_ERR.match(stripped)
        if sys_err_match:
            raw_key = sys_err_match.group(1).strip()
            err_detail = sys_err_match.group(2).strip()
            resolved_key = display_to_key.get(raw_key, raw_key)
            sys_info = lookup.get(resolved_key) if isinstance(lookup.get(resolved_key), dict) else {}
            display_name = str(sys_info.get("display_name") or resolved_key)
            target_group = _ensure_group(resolved_key, display_name)
            target_group["items"].append(
                {
                    "index": 0,
                    "ok": False,
                    "status": "error",
                    "ip": "",
                    "host": "",
                    "template_host": "",
                    "log_file": "",
                    "via": err_detail,
                    "raw": stripped,
                }
            )
            target_group["failed_count"] += 1
            continue

        if stripped.startswith("×") and "进程池不可用" not in stripped:
            target_group = current_group or _ensure_group("system", "系统执行")
            target_group["items"].append(
                {
                    "index": 0,
                    "ok": False,
                    "status": "error",
                    "ip": "",
                    "host": "",
                    "template_host": "",
                    "log_file": "",
                    "via": stripped.lstrip("×").strip(),
                    "raw": stripped,
                }
            )
            target_group["failed_count"] += 1

    return [group for group in groups if group["items"]]
