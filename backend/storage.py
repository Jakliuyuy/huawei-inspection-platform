"""任务产物与上传目录的磁盘管理。"""

from __future__ import annotations

import os
import shutil
import sqlite3
import zipfile
from pathlib import Path

from backend.config import config


def delete_job_storage(job: sqlite3.Row) -> None:
    for field in ("input_path", "output_path", "bundle_path"):
        value = job[field]
        if not value:
            continue
        path = Path(value)
        if path.is_file():
            path.unlink(missing_ok=True)
        elif path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
    # input_path 在准备阶段被改写成 prepared 子目录，需回溯到 uploads/<job_id> 整体清理
    input_value = job["input_path"]
    if input_value:
        input_path = Path(input_value)
        for candidate in (input_path, *input_path.parents):
            if candidate.name == job["id"] and candidate.parent == config.upload_dir:
                shutil.rmtree(candidate, ignore_errors=True)
                break


LEGACY_RECENT_LOGS_DIRNAME = "_recent_logs"


def remove_legacy_recent_logs_cache() -> None:
    """删掉早期版本留下的 _recent_logs 缓存。

    那份缓存每次上传都把 prepared/ 整棵复制一遍，却没有任何读取方，
    等于让磁盘占用翻倍。目录内容全部可从 uploads/<job_id>/prepared 还原。
    """
    legacy = config.upload_dir / LEGACY_RECENT_LOGS_DIRNAME
    if legacy.is_dir():
        shutil.rmtree(legacy, ignore_errors=True)


def create_bundle(output_dir: Path, bundle_path: Path) -> None:
    with zipfile.ZipFile(bundle_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for file in output_dir.rglob("*"):
            if file.is_file() and file != bundle_path:
                archive.write(file, arcname=file.relative_to(output_dir))


def sync_job_bundle(
    job_id: str,
    output_dir: Path,
    current_bundle: str | None,
    remaining_docx: list[str],
) -> str | None:
    """单删归档报告后原子同步任务结果压缩包。

    若 remaining_docx 非空且存在有效 DOCX 文件，则在 <job_id>.zip.tmp 重打包后
    os.replace 原子覆盖 <job_id>.zip 并返回路径；若为空则删除 <job_id>.zip 返回 None，
    始终保留 output_dir 下的 audit_matching_result.txt 供历史任务审计回退读取。
    """
    target_bundle = output_dir / f"{job_id}.zip"
    tmp_bundle = output_dir / f"{job_id}.zip.tmp"
    old_bundle = Path(current_bundle) if current_bundle else None

    docx_files: list[Path] = []
    seen_paths: set[Path] = set()
    for entry in remaining_docx:
        candidate = Path(entry)
        if not candidate.is_absolute():
            candidate = output_dir / candidate.name
        elif not candidate.is_file() and (output_dir / candidate.name).is_file():
            candidate = output_dir / candidate.name
        if candidate.is_file() and candidate.suffix.lower() == ".docx" and candidate not in seen_paths:
            seen_paths.add(candidate)
            docx_files.append(candidate)

    if not docx_files:
        tmp_bundle.unlink(missing_ok=True)
        target_bundle.unlink(missing_ok=True)
        if old_bundle is not None and old_bundle != target_bundle:
            old_bundle.unlink(missing_ok=True)
        return None

    output_dir.mkdir(parents=True, exist_ok=True)
    audit_txt = output_dir / "audit_matching_result.txt"
    try:
        with zipfile.ZipFile(tmp_bundle, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for docx_path in docx_files:
                arcname = (
                    docx_path.relative_to(output_dir)
                    if docx_path.is_relative_to(output_dir)
                    else Path(docx_path.name)
                )
                archive.write(docx_path, arcname=arcname)
            if audit_txt.is_file():
                archive.write(audit_txt, arcname="audit_matching_result.txt")
        os.replace(tmp_bundle, target_bundle)
    except Exception:
        tmp_bundle.unlink(missing_ok=True)
        raise

    if old_bundle is not None and old_bundle != target_bundle:
        old_bundle.unlink(missing_ok=True)
    return str(target_bundle)
