"""任务执行：线程池、进度回写与报告生成编排。"""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from backend.audit import record_audit
from backend.config import LOCAL_TZ, config, now_local
from backend.db import cleanup_expired_data, db_session
from backend.reports import sync_job_report_files
from backend.storage import create_bundle
from core.inspection_docx import validate_snapshot_against_template
from core.log_layout import detect_log_root
from core.report_service import (
    ReportPaths,
    build_audit_lookup_configs,
    generate_reports,
    load_config,
    parse_audit_lines,
    report_file_names,
)

job_executor = ThreadPoolExecutor(max_workers=config.max_job_workers)


def build_locked_system_config(locked: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """把锁定版本转换为报告引擎配置，并保留真实模板文件名。"""
    template_path = Path(locked["template_path"])
    if template_path.suffix.lower() != ".docx" or not template_path.is_file():
        raise FileNotFoundError(
            f"{locked['display_name']}模板文件不存在或不是 DOCX：{template_path.name}"
        )
    snapshot = locked["config"]
    validate_snapshot_against_template(snapshot, template_path)
    return {
        locked["system_key"]: {
            "display_name": locked["display_name"],
            "template": template_path.name,
            "recipients": locked.get("recipients", []),
            "hosts": {str(item["order"]): item["name"] for item in snapshot["devices"]},
            "devices": snapshot["devices"],
            "is_english_name": bool(snapshot.get("is_english_name", False)),
            "monthly": bool(snapshot.get("monthly", False)),
            "non_command_rules": snapshot.get("non_command_rules", []),
        }
    }


def require_locked_report(
    result,
    locked: dict[str, Any],
    *,
    expected_count: int = 1,
) -> None:
    """动态版本每个系统必须生成预期数量的 DOCX（常规为 1 份，周五 TOB 为日+周共 2 份）。"""
    if len(result.generated_files) == expected_count:
        return
    failures = [line.strip() for line in result.audit_lines if line.strip().startswith("×")]
    detail = "；".join(failures[-3:]) if failures else "报告引擎未返回 DOCX"
    raise RuntimeError(f"{locked['display_name']}未生成报告：{detail}")


def update_job(job_id: str, **fields: Any) -> None:
    if not fields:
        return
    columns = ", ".join(f"{key} = ?" for key in fields)
    values = list(fields.values()) + [job_id]
    with db_session() as conn:
        with conn:
            conn.execute(f"UPDATE jobs SET {columns} WHERE id = ?", values)


def _serialize_audit_summary(
    audit_lines: list[str],
    configs: dict[str, Any],
    locked_versions: list[dict[str, Any]],
) -> str:
    lookup = build_audit_lookup_configs(configs, locked_versions)
    return json.dumps(parse_audit_lines(audit_lines, lookup), ensure_ascii=False)


def process_job(job_id: str, user_id: int) -> None:
    configs: dict[str, Any] = {}
    locked_versions: list[dict[str, Any]] = []
    audit_lines: list[str] = []
    output_dir: Path | None = None

    try:
        cleanup_expired_data()
        with db_session() as conn:
            job = conn.execute(
                """
                SELECT jobs.*, users.username
                FROM jobs JOIN users ON users.id = jobs.user_id
                WHERE jobs.id = ?
                """,
                (job_id,),
            ).fetchone()
        if not job:
            return

        input_path = Path(job["input_path"])
        output_dir = config.report_dir / job_id
        output_dir.mkdir(parents=True, exist_ok=True)
        update_job(
            job_id,
            status="running",
            progress=5,
            status_detail="正在识别日志目录",
            started_at=now_local().isoformat(),
        )

        configs = load_config(config.config_path)
        locked_versions = json.loads(job["locked_versions"]) if job["locked_versions"] else []
        log_root = (
            input_path
            if locked_versions
            else (detect_log_root(input_path, list(configs)) or input_path)
        )

        def report_progress(
            completed_count: int,
            total_count: int,
            sys_key: str,
            sys_info: dict[str, Any],
        ) -> None:
            del sys_key
            base = 10
            span = 80
            progress = base + round((completed_count / max(total_count, 1)) * span)
            update_job(
                job_id,
                progress=progress,
                status_detail=f"正在生成 {sys_info['display_name']}（{completed_count}/{total_count}）",
            )

        # 用户在预览界面选定的范围与日期；旧任务这两列为 NULL，回落到原行为
        report_date = job["report_date"] or now_local().strftime("%Y-%m-%d")
        selected_systems = json.loads(job["selected_systems"]) if job["selected_systems"] else []

        update_job(job_id, progress=10, status_detail="已识别日志目录，开始生成报告")
        if locked_versions:
            generated_files: list[str] = []
            for completed, locked in enumerate(locked_versions, 1):
                version_config = build_locked_system_config(locked)
                config_path = input_path / f"version-{locked['version_id']}.json"
                config_path.write_text(
                    json.dumps(version_config, ensure_ascii=False), encoding="utf-8"
                )
                result = generate_reports(
                    paths=ReportPaths(
                        root=config.app_root,
                        config_path=config_path,
                        logs_base=log_root,
                        templates_dir=Path(locked["template_path"]).parent,
                        output_base=output_dir,
                    ),
                    log_root=log_root,
                    output_dir=output_dir,
                    target_date=report_date,
                    max_workers=1,
                    only_systems=[locked["system_key"]],
                )
                generated_files.extend(result.generated_files)
                audit_lines.extend(result.audit_lines)
                (output_dir / "audit_matching_result.txt").write_text(
                    "\n".join(audit_lines), encoding="utf-8"
                )
                expected_count = len(
                    report_file_names(
                        locked["system_key"],
                        version_config[locked["system_key"]],
                        report_date,
                    )
                )
                require_locked_report(result, locked, expected_count=expected_count)
                report_progress(
                    completed,
                    len(locked_versions),
                    locked["system_key"],
                    version_config[locked["system_key"]],
                )
            summary_log_root = str(log_root)
        else:
            summary = generate_reports(
                paths=ReportPaths(
                    root=config.app_root,
                    config_path=config.config_path,
                    logs_base=log_root.parent if log_root.parent.exists() else input_path,
                    templates_dir=config.template_dir,
                    output_base=output_dir,
                ),
                log_root=log_root,
                output_dir=output_dir,
                target_date=report_date,
                max_workers=max(1, config.max_job_workers),
                only_systems=selected_systems or None,
                progress_callback=report_progress,
            )
            generated_files = summary.generated_files
            audit_lines = summary.audit_lines
            summary_log_root = summary.log_root

        if not generated_files:
            raise RuntimeError("未生成任何 DOCX，请检查模板文件和日志匹配审计")

        audit_summary_json = _serialize_audit_summary(audit_lines, configs, locked_versions)
        update_job(job_id, progress=95, status_detail="正在打包结果文件")
        bundle_path = output_dir / f"{job_id}.zip"
        create_bundle(output_dir, bundle_path)
        update_job(
            job_id,
            status="completed",
            progress=100,
            status_detail="报告生成完成",
            output_path=str(output_dir),
            bundle_path=str(bundle_path),
            log_root=summary_log_root,
            finished_at=now_local().isoformat(),
            generated_files=json.dumps(generated_files, ensure_ascii=False),
            audit_summary=audit_summary_json,
            error_message=None,
        )
        with db_session() as conn:
            with conn:
                sync_job_report_files(
                    conn,
                    job_id=job_id,
                    user_id=user_id,
                    username=job["username"],
                    report_date=report_date,
                    generated_files=generated_files,
                    created_at=job["created_at"],
                    local_tz=LOCAL_TZ,
                )
        record_audit(
            user_id, "job_completed", f"任务 {job_id} 完成，生成 {len(generated_files)} 个文件"
        )
    except Exception as exc:
        message = str(exc).strip() or exc.__class__.__name__
        extra_fields: dict[str, Any] = {}
        if audit_lines:
            try:
                if output_dir is not None:
                    output_dir.mkdir(parents=True, exist_ok=True)
                    (output_dir / "audit_matching_result.txt").write_text(
                        "\n".join(audit_lines), encoding="utf-8"
                    )
                    extra_fields["output_path"] = str(output_dir)
                extra_fields["audit_summary"] = _serialize_audit_summary(
                    audit_lines, configs, locked_versions
                )
            except Exception:
                pass
        update_job(
            job_id,
            status="failed",
            progress=100,
            status_detail=f"任务执行失败：{message}",
            finished_at=now_local().isoformat(),
            error_message=message,
            bundle_path=None,
            generated_files="[]",
            **extra_fields,
        )
        record_audit(user_id, "job_failed", f"任务 {job_id} 失败: {message}")


def enqueue_job(job_id: str, user_id: int) -> None:
    job_executor.submit(process_job, job_id, user_id)
