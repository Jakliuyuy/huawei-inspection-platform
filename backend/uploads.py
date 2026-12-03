"""上传落盘、解压与散落日志智能归类。"""

from __future__ import annotations

from collections import Counter
from pathlib import Path
import re
import shutil
from typing import Any
import zipfile

from fastapi import HTTPException, UploadFile

from backend.config import (
    MAX_EXTRACTED_BYTES,
    MAX_EXTRACTED_FILES,
    MAX_UPLOAD_BYTES,
    SYSTEM_DIR_NAMES,
    config,
    now_local,
)
from core.log_layout import RE_PROMPT_HOST, all_known_system_dir_names
from core.report_service import load_config

RE_CONFIG_TRAIL = re.compile(
    r"(?:[_-](?:\d{4}[-]?\d{2}[-]?\d{2}|\d{6,14}|\d+\.\d+\.\d+\.\d+))+$"
)


def sanitize_member_name(name: str) -> str:
    normalized = Path(name.replace("\\", "/"))
    if normalized.is_absolute() or ".." in normalized.parts:
        raise HTTPException(status_code=400, detail="压缩包中包含非法路径")
    return str(normalized)


def extract_zip_safe(zip_path: Path, target_dir: Path) -> None:
    extracted_files = 0
    extracted_bytes = 0
    with zipfile.ZipFile(zip_path) as archive:
        for member in archive.infolist():
            member_name = sanitize_member_name(member.filename)
            if not member_name:
                continue
            if member.is_dir():
                destination = target_dir / member_name
                destination.mkdir(parents=True, exist_ok=True)
                continue
            extracted_files += 1
            if extracted_files > MAX_EXTRACTED_FILES:
                raise HTTPException(status_code=400, detail="压缩包解压后的文件数量超出限制")
            extracted_bytes += member.file_size
            if extracted_bytes > MAX_EXTRACTED_BYTES:
                raise HTTPException(status_code=400, detail="压缩包解压后的总大小超出限制")
            destination = target_dir / member_name
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source, destination.open("wb") as handle:
                shutil.copyfileobj(source, handle)


def is_supported_upload(path: Path) -> bool:
    return path.suffix.lower() in {".zip", ".log"}


def _resolve_configs(configs: dict[str, Any] | None) -> dict[str, Any]:
    if configs is not None:
        return configs
    try:
        return load_config(config.config_path)
    except Exception:
        return {}


def _read_prompt_host(path: Path) -> str:
    if not path.is_file():
        return ""
    try:
        with path.open("rb") as handle:
            raw = handle.read(4096)
    except OSError:
        return ""
    text = ""
    for encoding in ("utf-8-sig", "utf-8", "gbk", "gb18030"):
        try:
            text = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if not text:
        text = raw.decode("utf-8", errors="ignore")
    prompts = [item.strip() for item in RE_PROMPT_HOST.findall(text) if item.strip()]
    return Counter(prompts).most_common(1)[0][0].lower() if prompts else ""


def _infer_config_prefixed_system(path: Path, configs: dict[str, Any]) -> str:
    rest = path.stem[len("Config_") :]
    rest_lower = rest.lower()
    device_token = RE_CONFIG_TRAIL.sub("", rest_lower).strip("_- ")

    exact_host_to_sys: dict[str, str] = {}
    host_candidates: list[tuple[str, str]] = []
    for sys_key, info in configs.items():
        if not isinstance(info, dict):
            continue
        for host_name in (info.get("hosts") or {}).values():
            norm_host = str(host_name).strip().lower()
            if not norm_host:
                continue
            exact_host_to_sys.setdefault(norm_host, sys_key)
            if len(norm_host) >= 3:
                host_candidates.append((norm_host, sys_key))

    if device_token and device_token in exact_host_to_sys:
        return exact_host_to_sys[device_token]

    # 按主机名长度从长到短匹配边界（防止 JZ-5GToB-EOR-01 抢走 JZ-5GToB-EOR-01-HW）
    host_candidates.sort(key=lambda pair: len(pair[0]), reverse=True)
    for norm_host, sys_key in host_candidates:
        pattern = rf"(?<![a-z0-9]){re.escape(norm_host)}(?![a-z0-9])"
        if re.search(pattern, device_token or rest_lower):
            return sys_key

    prompt_host = _read_prompt_host(path)
    if prompt_host and prompt_host in exact_host_to_sys:
        return exact_host_to_sys[prompt_host]

    return "5GTob月巡检"


def infer_system_dir_from_log_name(
    path: Path,
    configs: dict[str, Any] | None = None,
) -> str:
    resolved_configs = _resolve_configs(configs)
    stem_upper = path.stem.upper()

    if stem_upper.startswith("CONFIG_"):
        return _infer_config_prefixed_system(path, resolved_configs)

    prefix_map: dict[str, str] = {}
    for system_name in (*resolved_configs.keys(), *SYSTEM_DIR_NAMES):
        prefix_map.setdefault(system_name.upper(), system_name)
        if system_name.startswith("NM"):
            prefix_map.setdefault(system_name.replace("NM", "NetMgmt").upper(), system_name)

    for upper_prefix in sorted(prefix_map, key=len, reverse=True):
        if stem_upper.startswith(upper_prefix + "_"):
            return prefix_map[upper_prefix]
    return ""


def move_uploaded_logs(
    saved_files: list[Path],
    input_dir: Path,
    target_dir: Path,
    configs: dict[str, Any] | None = None,
) -> bool:
    log_files = [path for path in saved_files if path.suffix.lower() == ".log"]
    if not log_files:
        return False

    resolved_configs = _resolve_configs(configs)
    has_nested_layout = any(len(path.relative_to(input_dir).parts) > 1 for path in log_files)
    if has_nested_layout:
        for log_file in log_files:
            relative_path = log_file.relative_to(input_dir)
            destination = target_dir / relative_path
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(log_file), str(destination))
        return True

    date_dir = target_dir / now_local().strftime("%Y-%m-%d")
    date_dir.mkdir(parents=True, exist_ok=True)
    for log_file in log_files:
        system_dir = infer_system_dir_from_log_name(log_file, resolved_configs)
        destination_dir = date_dir / system_dir if system_dir else date_dir
        destination_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(str(log_file), str(destination_dir / log_file.name))
    return True


def sort_loose_logs(
    prepared_dir: Path,
    configs: dict[str, Any] | None = None,
) -> None:
    """把散落在日期目录（或根目录）下的零散 .log 按文件名智能归入系统目录。

    已处在任意已知系统目录（含 NetMgmt1~3 别名）下的文件保持不动，summary 文件跳过。
    """
    resolved_configs = _resolve_configs(configs)
    system_keys = list(dict.fromkeys([*resolved_configs.keys(), *SYSTEM_DIR_NAMES]))
    known_dirs = all_known_system_dir_names(system_keys)

    for log_file in sorted(prepared_dir.rglob("*.log")):
        if "summary" in log_file.name.lower():
            continue
        rel_parent_parts = log_file.relative_to(prepared_dir).parts[:-1]
        if any(part in known_dirs for part in rel_parent_parts):
            continue
        system_name = infer_system_dir_from_log_name(log_file, resolved_configs)
        if not system_name:
            continue
        target_dir = log_file.parent / system_name
        target_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(str(log_file), str(target_dir / log_file.name))


def save_uploads(job_dir: Path, files: list[UploadFile]) -> Path:
    input_dir = job_dir / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    prepared_dir = job_dir / "prepared"

    try:
        total_size = 0
        saved_files: list[Path] = []
        for upload in files:
            if not upload.filename:
                continue
            relative_name = sanitize_member_name(upload.filename)
            relative_path = Path(relative_name)
            if not is_supported_upload(relative_path):
                raise HTTPException(status_code=400, detail=f"不支持的文件类型: {upload.filename}")
            target = input_dir / relative_path
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("wb") as handle:
                while chunk := upload.file.read(1024 * 1024):
                    total_size += len(chunk)
                    if total_size > MAX_UPLOAD_BYTES:
                        raise HTTPException(status_code=400, detail="上传文件总大小超出限制")
                    handle.write(chunk)
            saved_files.append(target)

        prepared_dir.mkdir(parents=True, exist_ok=True)
        configs = _resolve_configs(None)

        zip_files = [path for path in saved_files if path.suffix.lower() == ".zip"]
        moved_logs = move_uploaded_logs(saved_files, input_dir, prepared_dir, configs)
        for zip_file in zip_files:
            try:
                extract_zip_safe(zip_file, prepared_dir)
            finally:
                zip_file.unlink(missing_ok=True)
        sort_loose_logs(prepared_dir, configs)
    finally:
        shutil.rmtree(input_dir, ignore_errors=True)

    if zip_files or moved_logs:
        return prepared_dir
    raise HTTPException(status_code=400, detail="未发现可处理的日志文件")
