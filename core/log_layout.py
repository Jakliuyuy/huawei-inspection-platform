"""日志目录布局识别与完整度统计。

预览与生成**必须**共用这里的目录解析和日志筛选，否则预览报出的
"GPRS 12/15" 与生成时实际读到的文件不是一回事，预览就在撒谎。
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from functools import lru_cache
from pathlib import Path
import re
from typing import Any, Iterator, Sequence

from docx import Document

HEAD_READ_BYTES = 8192
RE_IP = re.compile(r"(\d+\.\d+\.\d+\.[1-9]\d*)")
RE_PROMPT_HOST = re.compile(r"^(?:HRP_[MS])?<([^<>\s]+)>", re.M)
RE_DATE_DIR = re.compile(
    r"(?<!\d)(20\d{2})[-_.]?(0?[1-9]|1[0-2])[-_.]?(0?[1-9]|[12]\d|3[01])(?!\d)"
)


def system_dir_candidates(sys_key: str) -> list[str]:
    """一个系统可能对应的目录名。

    配置里键是 NM1/NM2/NM3，而现场目录常写成 NetMgmt1 等。
    """
    names = [sys_key]
    if sys_key.startswith("NM"):
        names.append(sys_key.replace("NM", "NetMgmt"))
    return names


def all_known_system_dir_names(system_keys: Sequence[str]) -> set[str]:
    """返回全部已知系统目录名集合（含 NM1~3 对应的 NetMgmt1~3 别名）。"""
    known: set[str] = set()
    for key in system_keys:
        known.update(system_dir_candidates(key))
    return known


def resolve_system_log_dir(log_root: Path, sys_key: str) -> Path | None:
    for name in system_dir_candidates(sys_key):
        candidate = log_root / name
        if candidate.is_dir():
            return candidate
    return None


def iter_system_logs(log_dir: Path) -> Iterator[Path]:
    """该系统目录下参与生成的日志文件。

    summary 文件不是设备日志，生成时会跳过，统计时也必须跳过——否则
    预览的"实到"会比实际参与匹配的多。
    """
    for path in sorted(log_dir.glob("*.log")):
        if "summary" in path.name.lower():
            continue
        yield path


@dataclass
class SystemStat:
    key: str
    display_name: str
    expected: int
    actual: int
    has_logs: bool
    monthly: bool = False
    missing_hosts: list[str] = field(default_factory=list)
    unconfigured_hosts: bool = False

    @property
    def missing(self) -> int:
        if self.unconfigured_hosts:
            return 0
        if self.missing_hosts:
            return len(self.missing_hosts)
        return max(self.expected - self.actual, 0)


def _decode_bytes_safe(raw: bytes, *, truncated: bool = False) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gbk", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            if truncated:
                for trim in (1, 2, 3):
                    if len(raw) > trim:
                        try:
                            return raw[:-trim].decode(encoding)
                        except UnicodeDecodeError:
                            continue
            continue
    return raw.decode("utf-8", errors="ignore")


def _read_head_text(path: Path, max_bytes: int = HEAD_READ_BYTES) -> tuple[str, bool]:
    """读取文件前 max_bytes 字节并返回 (文本, 是否已读完全文)。"""
    try:
        with path.open("rb") as handle:
            raw = handle.read(max_bytes + 1)
    except OSError:
        return "", True
    is_complete = len(raw) <= max_bytes
    if not is_complete:
        raw = raw[:max_bytes]
    return _decode_bytes_safe(raw, truncated=not is_complete), is_complete


class _LogProbe:
    """单份日志的轻量匹配探针（默认仅读前 8KB，按需惰性扫全文 IP）。"""

    __slots__ = (
        "path",
        "stem_lower",
        "filename_ip",
        "real_hostname_lower",
        "file_subject",
        "head_ips",
        "_head_complete",
        "_full_ips",
    )

    def __init__(self, path: Path, prefix_tokens: Sequence[str]) -> None:
        self.path = path
        self.stem_lower = path.stem.lower()
        head_text, is_complete = _read_head_text(path)
        self._head_complete = is_complete
        self._full_ips: set[str] | None = None

        prompts = [name.strip() for name in RE_PROMPT_HOST.findall(head_text) if name.strip()]
        self.real_hostname_lower = Counter(prompts).most_common(1)[0][0].lower() if prompts else ""

        ips_in_name = RE_IP.findall(path.name)
        self.filename_ip = next(
            (ip for ip in ips_in_name if not ip.startswith(("127.", "0.", "1.23.", "1.3."))),
            "",
        )
        self.head_ips = set(RE_IP.findall(head_text))

        parts = path.stem.split("_")
        prefix = parts[0].upper() if parts else ""
        is_sys_prefix = any(token in prefix for token in prefix_tokens)
        self.file_subject = (parts[1] if len(parts) >= 2 and is_sys_prefix else parts[0]).lower()

    def has_content_ip(self, target_ip: str) -> bool:
        if target_ip in self.head_ips:
            return True
        if self._head_complete:
            return False
        if self._full_ips is None:
            try:
                full_text = _decode_bytes_safe(self.path.read_bytes(), truncated=False)
                self._full_ips = set(RE_IP.findall(full_text))
            except OSError:
                self._full_ips = set()
        return target_ip in self._full_ips


def _subject_matches(target: str, subject: str) -> bool:
    if not target or len(target) < 3 or not subject:
        return False
    return (
        target == subject
        or (target in subject and target[-3:] == subject[-3:])
        or (subject in target and subject[-3:] == target[-3:])
    )


def _stem_token_matches(target: str, stem_lower: str) -> bool:
    if not target or len(target) < 3:
        return False
    pattern = rf"(?<![a-z0-9]){re.escape(target)}(?![a-z0-9])"
    return re.search(pattern, stem_lower) is not None


@lru_cache(maxsize=64)
def _load_template_headers(
    resolved_path: str,
    mtime_ns: int,
    is_monthly: bool,
) -> dict[int, tuple[str, str]]:
    """提取并缓存 DOCX 模板中各表格的 (target_ip, template_host)。"""
    del mtime_ns
    doc = Document(resolved_path)
    headers: dict[int, tuple[str, str]] = {}
    for index, table in enumerate(doc.tables, 1):
        if not table.rows:
            continue
        if is_monthly:
            header_cells = table.rows[0].cells
            header_texts = [cell.text.strip() for cell in header_cells]
            if "设备名称" not in header_texts:
                continue
            target_ip = ""
            template_host = ""
            for col_idx, cell in enumerate(header_cells):
                label = cell.text.strip()
                if label not in ("设备名称", "设备IP") or col_idx + 1 >= len(header_cells):
                    continue
                value = header_cells[col_idx + 1].text.strip()
                if label == "设备名称":
                    template_host = value
                else:
                    target_ip = value
            headers[index] = (target_ip, template_host)
        else:
            target_ip = ""
            template_host = ""
            for row in table.rows[:2]:
                for cell in row.cells:
                    match = RE_IP.search(cell.text)
                    if match:
                        target_ip = match.group(1)
                    if any(keyword in cell.text for keyword in ("型号", "名称", "设备")):
                        parts = re.split(r"[:：]", cell.text)
                        template_host = parts[1].strip() if len(parts) > 1 else ""
            headers[index] = (target_ip, template_host)
    return headers


def _get_cached_template_headers(
    templates_dir: Path | None,
    template_name: str,
    is_monthly: bool,
) -> dict[int, tuple[str, str]] | None:
    if templates_dir is None or not template_name:
        return None
    template_path = templates_dir / template_name
    try:
        if not template_path.is_file():
            return None
        resolved = template_path.resolve()
        stat = resolved.stat()
        return _load_template_headers(str(resolved), stat.st_mtime_ns, is_monthly)
    except Exception:
        return None


def _fast_match_probe(
    pool: list[_LogProbe],
    config_host: str,
    config_ip: str = "",
    *,
    allow_stem_token: bool = False,
) -> _LogProbe | None:
    target = config_host.lower()
    if config_ip:
        for idx, probe in enumerate(pool):
            if config_ip == probe.filename_ip:
                return pool.pop(idx)
    if target and len(target) >= 3:
        for idx, probe in enumerate(pool):
            if target == probe.real_hostname_lower:
                return pool.pop(idx)
        for idx, probe in enumerate(pool):
            if _subject_matches(target, probe.file_subject):
                return pool.pop(idx)
        if allow_stem_token:
            for idx, probe in enumerate(pool):
                if _stem_token_matches(target, probe.stem_lower):
                    return pool.pop(idx)
    return None


def _full_match_probe(
    pool: list[_LogProbe],
    target_ip: str,
    template_host: str,
    config_host: str,
) -> _LogProbe | None:
    """与 core.report_service.find_match 保持完全一致的四步匹配优先级。"""
    t_host = template_host.lower()
    c_host = config_host.lower()

    if target_ip:
        for idx, probe in enumerate(pool):
            if target_ip == probe.filename_ip:
                return pool.pop(idx)

    for target in (c_host, t_host):
        if not target or len(target) < 3:
            continue
        for idx, probe in enumerate(pool):
            if target == probe.real_hostname_lower:
                return pool.pop(idx)

    for target in (c_host, t_host):
        if not target or len(target) < 3:
            continue
        for idx, probe in enumerate(pool):
            if _subject_matches(target, probe.file_subject):
                return pool.pop(idx)

    if target_ip:
        for idx, probe in enumerate(pool):
            if probe.has_content_ip(target_ip):
                return pool.pop(idx)

    return None


def _ordered_host_entries(raw_hosts: dict[str, Any]) -> list[tuple[int | None, str, str]]:
    items: list[tuple[tuple[int, int | str], int | None, str, str]] = []
    for raw_key, host_name in raw_hosts.items():
        key_str = str(raw_key)
        name = str(host_name).strip()
        if key_str.isdigit():
            idx = int(key_str)
            sort_key: tuple[int, int | str] = (0, idx)
        else:
            idx = None
            sort_key = (1, key_str)
        items.append((sort_key, idx, key_str, name))
    items.sort(key=lambda entry: entry[0])
    return [(idx, key_str, name) for _, idx, key_str, name in items]


def preview_system_stats(
    log_root: Path,
    configs: dict[str, Any],
    templates_dir: Path | None = None,
) -> list[SystemStat]:
    """逐系统统计实到/应到设备数与精确缺失主机清单。

    - 无 hosts 清单的系统（如 NM1~NM3）：设 unconfigured_hosts=True, expected=actual, missing_hosts=[]。
    - 有 hosts 清单的系统：先通过每文件前 8KB（<Prompt>/文件名 IP/file_subject）快速匹配；
      若仍有未命中槽位且存在模板文件，则惰性回退到 @lru_cache 缓存的模板表头 (target_ip, template_host)
      完成精确匹配，即使 actual >= expected 也能检出重复上传掩盖下的漏采主机。
    """
    prefix_tokens = tuple(
        key.upper() for key in (*configs.keys(), "NETMGMT", "NM", "SMS", "GPRS", "CONFIG")
    )
    stats: list[SystemStat] = []

    for key, info in configs.items():
        monthly = bool(info.get("monthly", False))
        log_dir = resolve_system_log_dir(log_root, key)
        log_paths = list(iter_system_logs(log_dir)) if log_dir else []
        actual = len(log_paths)
        raw_hosts = info.get("hosts") or {}

        if not raw_hosts:
            stats.append(
                SystemStat(
                    key=key,
                    display_name=info.get("display_name", key),
                    expected=actual,
                    actual=actual,
                    has_logs=actual > 0,
                    monthly=monthly,
                    missing_hosts=[],
                    unconfigured_hosts=True,
                )
            )
            continue

        ordered_hosts = _ordered_host_entries(raw_hosts)
        expected = len(ordered_hosts)
        if actual == 0:
            stats.append(
                SystemStat(
                    key=key,
                    display_name=info.get("display_name", key),
                    expected=expected,
                    actual=0,
                    has_logs=False,
                    monthly=monthly,
                    missing_hosts=[name for _, _, name in ordered_hosts if name],
                    unconfigured_hosts=False,
                )
            )
            continue

        probes = [_LogProbe(path, prefix_tokens) for path in log_paths]
        device_ip_by_slot: dict[int, str] = {}
        for device in info.get("devices", []):
            slot = (
                device["table_index"] + 1
                if isinstance(device.get("table_index"), int)
                else device.get("order")
            )
            if isinstance(slot, int) and device.get("ip"):
                device_ip_by_slot[slot] = str(device["ip"])

        template_name = str(info.get("template", ""))
        can_use_template = bool(
            templates_dir is not None
            and template_name
            and (templates_dir / template_name).is_file()
        )

        # 阶段一：仅凭前 8KB 探针快速匹配
        fast_pool = list(probes)
        fast_missing: list[str] = []
        for slot_idx, _, host_name in ordered_hosts:
            cfg_ip = device_ip_by_slot.get(slot_idx, "") if slot_idx is not None else ""
            matched = _fast_match_probe(
                fast_pool,
                host_name,
                cfg_ip,
                allow_stem_token=not can_use_template,
            )
            if matched is None and host_name:
                fast_missing.append(host_name)

        if not fast_missing or not can_use_template:
            missing_hosts = fast_missing
        else:
            # 阶段二：惰性读取（并缓存）DOCX 模板表头执行与生成引擎一致的四步匹配
            headers = _get_cached_template_headers(templates_dir, template_name, monthly)
            if headers is None:
                missing_hosts = fast_missing
            else:
                full_pool = list(probes)
                missing_hosts = []
                for slot_idx, _, host_name in ordered_hosts:
                    target_ip, template_host = (
                        headers.get(slot_idx, ("", "")) if slot_idx is not None else ("", "")
                    )
                    if not target_ip and slot_idx is not None:
                        target_ip = device_ip_by_slot.get(slot_idx, "")
                    matched = _full_match_probe(full_pool, target_ip, template_host, host_name)
                    if matched is None:
                        label = host_name or template_host
                        if label:
                            missing_hosts.append(label)

        stats.append(
            SystemStat(
                key=key,
                display_name=info.get("display_name", key),
                expected=expected,
                actual=actual,
                has_logs=True,
                monthly=monthly,
                missing_hosts=missing_hosts,
                unconfigured_hosts=False,
            )
        )

    return stats


def _extract_date_tuple(name: str) -> tuple[int, int, int] | None:
    found: tuple[int, int, int] | None = None
    for match in RE_DATE_DIR.finditer(name):
        year, month, day = (int(group) for group in match.groups())
        try:
            datetime(year, month, day)
        except ValueError:
            continue
        found = (year, month, day)
    return found


def _dir_sort_key(path: Path) -> tuple[int, tuple[int, int, int], str]:
    dt = _extract_date_tuple(path.name)
    if dt is not None:
        return (1, dt, path.as_posix())
    return (0, (0, 0, 0), path.as_posix())


def detect_log_root(base: Path, system_keys: Sequence[str]) -> Path | None:
    """在上传解压后的目录里找出真正的日志根。

    优先级：
    1. 浅层优先（base 自身 -> 直接子目录 -> 更深嵌套层）：凡包含已知系统目录
       （含 NetMgmt1~3 别名）的目录，取最浅命中层中同层最新的一个 [-1]；
    2. 日期目录正则兜底：按日历日期排序取最新的一个 [-1]；
    3. 未命中返回 None。
    """
    if not base.is_dir():
        return None

    known_names = all_known_system_dir_names(system_keys)

    def _has_system_subdir(directory: Path) -> bool:
        return any((directory / name).is_dir() for name in known_names)

    if _has_system_subdir(base):
        return base

    by_depth: dict[int, list[Path]] = {}
    for child in base.rglob("*"):
        if not child.is_dir():
            continue
        rel_parts = child.relative_to(base).parts
        if any(part in known_names for part in rel_parts):
            continue
        if _has_system_subdir(child):
            by_depth.setdefault(len(rel_parts), []).append(child)

    if by_depth:
        shallowest = min(by_depth)
        candidates = sorted(by_depth[shallowest], key=_dir_sort_key)
        return candidates[-1]

    date_dirs: list[tuple[tuple[int, int, int], int, str, Path]] = []
    for child in base.rglob("*"):
        if not child.is_dir():
            continue
        dt = _extract_date_tuple(child.name)
        if dt is not None:
            depth = len(child.relative_to(base).parts)
            date_dirs.append((dt, depth, child.as_posix(), child))

    if date_dirs:
        date_dirs.sort(key=lambda item: (item[0], item[1], item[2]))
        return date_dirs[-1][3]

    return None
