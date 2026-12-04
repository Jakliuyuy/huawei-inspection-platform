"""动态巡检版本、VBS 与严格日志清单的关键回归。"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest
from docx import Document
from fastapi import HTTPException

from core.inspection_docx import parse_template, validate_read_only_command, validate_snapshot
from core.vbs_generator import DIGEST_PLACEHOLDER, canonical_digest, generate_vbs


def _snapshot(name: str = 'R1"quoted') -> dict:
    return {
        "system_key": "IMS", "display_name": "IMS网络设备", "template": "template.docx",
        "devices": [{"order": 1, "name": name, "ip": "10.0.0.1", "driver": "huawei_vrp", "table_index": 0, "commands": [
            {"command": "display version", "timeout_seconds": 30, "result_cell": {"table": 0, "row": 4, "column": 2}},
            {"command": "display device", "timeout_seconds": 60, "result_cell": {"table": 0, "row": 5, "column": 2}},
        ]}], "non_command_rules": [],
    }


def test_template_parser_extracts_device_commands_and_mapping(tmp_path: Path):
    path = tmp_path / "inspection.docx"; doc = Document(); table = doc.add_table(rows=6, cols=3)
    table.cell(0, 0).text = "设备名称: IMS-R1"; table.cell(1, 0).text = "IP: 10.0.0.1"
    table.cell(4, 1).text = "display version"; table.cell(5, 1).text = "display device"; doc.save(path)
    result = parse_template(path, system_key="IMS", display_name="IMS网络设备")
    assert result["devices"][0]["name"] == "IMS-R1"
    assert result["devices"][0]["ip"] == "10.0.0.1"
    assert result["devices"][0]["commands"][1]["result_cell"] == {"table": 0, "row": 5, "column": 2}


def test_template_parser_uses_headers_and_skips_device_inventory(tmp_path: Path):
    path = tmp_path / "inspection.docx"; doc = Document()
    inventory = doc.add_table(rows=2, cols=4)
    for column, value in enumerate(("区域", "网元类型", "网元名称", "网元IP")):
        inventory.cell(0, column).text = value
    for column, value in enumerate(("拉萨", "CE8861", "JZ-5GToB-EOR-01", "10.237.1.98")):
        inventory.cell(1, column).text = value
    table = doc.add_table(rows=4, cols=6)
    for column, value in enumerate(("设备型号", "CE8861", "设备名称", "JZ-5GToB-EOR-01", "设备IP", "10.237.1.98")):
        table.cell(0, column).text = value
    for column, value in enumerate(("巡检类别", "巡检项", "巡检命令", "巡检结果", "巡检状态", "备注")):
        table.cell(1, column).text = value
    table.cell(2, 1).text = "配置备份"; table.cell(2, 2).text = "Display current-configuration"
    table.cell(3, 1).text = "版本核对"; table.cell(3, 2).text = "Display version"; table.cell(3, 3).text = "<LW-5GToB-EOR-01>Display version\nVersion 1"
    doc.save(path)

    result = parse_template(path, system_key="5GTOB", display_name="5G ToB")

    assert len(result["devices"]) == 1
    assert result["devices"][0]["name"] == "LW-5GToB-EOR-01"
    assert result["devices"][0]["ip"] == "10.237.1.98"
    assert [item["command"] for item in result["devices"][0]["commands"]] == ["Display current-configuration", "Display version"]
    assert result["devices"][0]["commands"][0]["result_cell"] == {"table": 1, "row": 2, "column": 3}


@pytest.mark.parametrize("command", ["system-view", "display version; reboot", "save", "undo interface x", "show run | delete"])
def test_dangerous_commands_are_blocked(command: str):
    with pytest.raises(HTTPException): validate_read_only_command(command)


def test_snapshot_rejects_duplicate_name_and_ip():
    snapshot = _snapshot("R1"); snapshot["devices"].append({**snapshot["devices"][0], "order": 2})
    with pytest.raises(HTTPException) as error: validate_snapshot(snapshot)
    assert error.value.status_code == 409


def test_vbs_escapes_dynamic_values_and_has_stable_canonical_digest():
    script, digest = generate_vbs("IMS", 3, validate_snapshot(_snapshot()))
    assert 'R1""quoted' in script
    assert "display version" in script and "Const SYSTEM_VERSION = 3" in script
    assert digest in script
    assert canonical_digest(script) == digest
    assert DIGEST_PLACEHOLDER not in script
    assert 'logsPath = fso.BuildPath(basePath, "logs")' in script
    assert 'datePath = fso.BuildPath(logsPath, DateFolder(Date))' in script
    assert 'BuildLogRoot = fso.BuildPath(datePath, SYSTEM_KEY)' in script
    assert 'SendCommandAndWait screenObj, prompt, "screen-length 0 temporary", 10, 1' in script
    assert "WaitForLoginPrompt(screenObj, 10)" in script
    assert "WaitForPromptOrHandleMore" in script
    assert "HasVisiblePasswordDecisionPrompt" in script
    assert "tabObj.Session.Log True" in script
    assert "tabObj.Session.Log True, True" not in script
    assert 'SYSTEM_KEY & "_summary_" & runStamp & ".log"' in script
    assert '"device_not_connected"' in script
    assert '"logging_failed"' in script
    assert "DeviceAlias(d(0))" in script
    assert "ResolveByExactIp" in script
    assert "ContainsTokenIp" in script
    assert "ContainsTokenName" in script
    assert "ExtractPromptHost" in script


def _write_valid_batch(root: Path, *, digest: str, status: str = "success", include_second: bool = True):
    rows = [
        "system_key\tsystem_version\tscript_sha256\tdevice_name\tip\tlog_file\tcommand_index\tcommand\ttimeout_seconds\tstatus",
        f"IMS\t3\t{digest}\tR1\t10.0.0.1\tR1_10.0.0.1.log\t1\tdisplay version\t30\t{status}",
    ]
    if include_second: rows.append(f"IMS\t3\t{digest}\tR1\t10.0.0.1\tR1_10.0.0.1.log\t2\tdisplay device\t60\tsuccess")
    (root / "inspection-manifest.tsv").write_text("\n".join(rows), encoding="utf-8")
    (root / "R1_10.0.0.1.log").write_text("<R1>display version\nVersion 1\n<R1>display device\nDevice normal\n<R1>", encoding="utf-8")


def test_manifest_requires_every_command_and_digest(tmp_path: Path):
    from backend.log_batches import validate

    version = {"system_key": "IMS", "version": 3, "vbs_sha256": "a" * 64, "config_json": json.dumps(_snapshot("R1"), ensure_ascii=False)}
    _write_valid_batch(tmp_path, digest="a" * 64)
    report, _ = validate(tmp_path, version); assert report["valid"] is True
    _write_valid_batch(tmp_path, digest="b" * 64, include_second=False)
    report, _ = validate(tmp_path, version)
    assert report["valid"] is False
    assert any("摘要不符" in issue for issue in report["issues"])
    assert any("缺命令" in issue for issue in report["issues"])


def test_manifest_blocks_timeout_and_cli_error(tmp_path: Path):
    from backend.log_batches import validate

    version = {"system_key": "IMS", "version": 3, "vbs_sha256": "a" * 64, "config_json": json.dumps(_snapshot("R1"), ensure_ascii=False)}
    _write_valid_batch(tmp_path, digest="a" * 64, status="timeout")
    log = tmp_path / "R1_10.0.0.1.log"; log.write_text(log.read_text(encoding="utf-8") + "\nError: unknown command", encoding="utf-8")
    report, _ = validate(tmp_path, version)
    assert not report["valid"]
    assert any("timeout" in issue for issue in report["issues"])
    assert any("CLI 错误" in issue for issue in report["issues"])


def test_report_index_prefers_job_report_date(tmp_path: Path):
    from backend.reports import rebuild_report_file_index

    database = tmp_path / "app.db"; report = tmp_path / "report.docx"; Document().save(report)
    conn = sqlite3.connect(database); conn.row_factory = sqlite3.Row
    conn.executescript("""CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT); CREATE TABLE jobs(id TEXT PRIMARY KEY,user_id INTEGER,created_at TEXT,report_date TEXT,generated_files TEXT); CREATE TABLE report_files(id INTEGER PRIMARY KEY,job_id TEXT,user_id INTEGER,username TEXT,report_date TEXT,file_name TEXT,file_path TEXT UNIQUE,file_size INTEGER,modified_at TEXT,created_at TEXT);""")
    conn.execute("INSERT INTO users VALUES (1,'admin')"); conn.execute("INSERT INTO jobs VALUES ('j1',1,'2026-01-01T00:00:00+08:00','2026-07-24',?)", (json.dumps([str(report)]),)); conn.commit(); conn.close()
    def connect():
        value=sqlite3.connect(database); value.row_factory=sqlite3.Row; return value
    from datetime import timezone
    rebuild_report_file_index(db_connect=connect, local_tz=timezone.utc)
    conn=connect(); indexed=conn.execute("SELECT report_date FROM report_files").fetchone()[0]; conn.close()
    assert indexed == "2026-07-24"


def test_dynamic_report_uses_result_cells_and_skips_unmapped_tables(tmp_path: Path):
    from core.report_service import process_system

    templates = tmp_path / "templates"; templates.mkdir()
    logs = tmp_path / "logs" / "TOB_"; logs.mkdir(parents=True)
    output = tmp_path / "output"; output.mkdir()

    template = Document()
    inventory = template.add_table(rows=2, cols=2)
    inventory.cell(0, 0).text = "设备清单"
    inventory.cell(1, 0).text = "Router1"
    for name, ip, old_days in (("Router1", "10.0.0.1", 100), ("Router2", "10.0.0.2", 200)):
        table = template.add_table(rows=4, cols=4)
        table.cell(0, 0).text = f"设备名称: {name}"
        table.cell(0, 1).text = f"设备IP: {ip}"
        table.cell(3, 2).text = "Display version"
        table.cell(3, 3).text = f"uptime is {old_days} days"
    template.save(templates / "template.docx")

    (logs / "TOB__Router1.log").write_text(
        "<Router1>Display version\nHUAWEI uptime is 2175 days\n<Router1>", encoding="utf-8"
    )
    (logs / "TOB__Router2.log").write_text(
        "<Router2>Display version\nHUAWEI uptime is 3000 days\n<Router2>", encoding="utf-8"
    )
    devices = [
        {
            "order": order,
            "name": name,
            "ip": ip,
            "table_index": order,
            "commands": [
                {
                    "command": "Display version",
                    "timeout_seconds": 120,
                    "result_cell": {"table": order, "row": 3, "column": 3},
                }
            ],
        }
        for order, name, ip in ((1, "Router1", "10.0.0.1"), (2, "Router2", "10.0.0.2"))
    ]
    system = {
        "display_name": "TOB月巡检",
        "template": "template.docx",
        "hosts": {"1": "Router1", "2": "Router2"},
        "devices": devices,
        "non_command_rules": [],
    }

    audit, generated = process_system(
        "TOB_", system, tmp_path / "logs", output, "2026-08-01", {"TOB_": system}, templates
    )

    assert len(generated) == 1
    report = Document(generated[0])
    assert report.tables[0].cell(1, 0).text == "Router1"
    assert "2175 days" in report.tables[1].cell(3, 3).text, audit
    assert "3000 days" in report.tables[2].cell(3, 3).text
    assert not any("匹配失败" in line for line in audit)


def test_locked_version_preserves_real_template_name_and_rejects_missing_file(tmp_path: Path):
    from backend.jobs import build_locked_system_config

    template = tmp_path / "TOC_Template.docx"
    doc = Document(); table = doc.add_table(rows=6, cols=3)
    table.cell(4, 1).text = "display version"
    table.cell(5, 1).text = "display device"
    doc.save(template)
    locked = {
        "system_key": "TOC",
        "display_name": "TOC系统网络设备",
        "template_path": str(template),
        "config": _snapshot("TOC-Router-01"),
        "recipients": [],
    }

    system = build_locked_system_config(locked)["TOC"]

    assert system["template"] == "TOC_Template.docx"
    template.unlink()
    with pytest.raises(FileNotFoundError, match="TOC_Template.docx"):
        build_locked_system_config(locked)


def test_template_validation_rejects_out_of_range_and_wrong_command_row(tmp_path: Path):
    from core.inspection_docx import validate_snapshot_against_template

    template = tmp_path / "template.docx"
    doc = Document(); table = doc.add_table(rows=6, cols=3)
    table.cell(4, 1).text = "display version"
    table.cell(5, 1).text = "display device"
    doc.save(template)
    snapshot = _snapshot("Router1")

    validate_snapshot_against_template(snapshot, template)
    snapshot["devices"][0]["commands"][0]["result_cell"]["row"] = 5
    with pytest.raises(HTTPException, match="与模板第 6 行不一致"):
        validate_snapshot_against_template(snapshot, template)
    snapshot["devices"][0]["commands"][0]["result_cell"]["row"] = 99
    with pytest.raises(HTTPException, match="超出模板范围"):
        validate_snapshot_against_template(snapshot, template)


def test_locked_version_cannot_succeed_without_a_docx():
    from backend.jobs import require_locked_report

    result = SimpleNamespace(
        generated_files=[],
        audit_lines=["", "=== TOC系统网络设备 ===", "× TOC: 找不到模板 TOC_Template.docx"],
    )

    with pytest.raises(RuntimeError, match="未生成报告.*找不到模板"):
        require_locked_report(result, {"display_name": "TOC系统网络设备"})


def test_bootstrap_monthly_system_maps_table_index_without_conflict(tmp_path: Path, monkeypatch):
    from backend import config as config_mod
    from backend import db as db_mod
    from backend import inspection_systems as sys_mod

    repo_root = Path(__file__).resolve().parent.parent
    data_root = tmp_path / "data"
    monkeypatch.setattr(config_mod.config, "data_root", data_root)
    monkeypatch.setattr(config_mod.config, "runtime_dir", data_root / "runtime")
    monkeypatch.setattr(config_mod.config, "upload_dir", data_root / "uploads")
    monkeypatch.setattr(config_mod.config, "report_dir", data_root / "reports")
    monkeypatch.setattr(config_mod.config, "database_path", data_root / "runtime" / "app.db")
    monkeypatch.setattr(config_mod.config, "system_artifact_dir", data_root / "inspection-systems")
    monkeypatch.setattr(config_mod.config, "log_batch_dir", data_root / "log-batches")
    monkeypatch.setattr(config_mod.config, "template_dir", repo_root / "assets" / "templates")
    monkeypatch.setattr(config_mod.config, "config_path", repo_root / "config" / "report.json")

    db_mod.initialize_database()
    sys_mod.bootstrap_from_legacy()

    systems = {item["system_key"]: item for item in sys_mod.list_systems()}
    assert "5GTob月巡检" in systems
    versions = sys_mod.list_versions(systems["5GTob月巡检"]["id"])
    snap = versions[0]["config"]
    assert snap.get("monthly") is True
    assert [d["name"] for d in snap["devices"]] == [
        "JZ-5GToB-EOR-01",
        "JZ-5GToB-EOR-02",
        "LW-5GToB-EOR-03",
        "LW-5GToB-EOR-04",
    ]


def test_locked_job_persists_audit_summary_on_success_and_failure(tmp_path: Path, monkeypatch):
    from backend import config as config_mod
    from backend import db as db_mod
    from backend.jobs import process_job

    repo_root = Path(__file__).resolve().parent.parent
    data_root = tmp_path / "data"
    monkeypatch.setattr(config_mod.config, "data_root", data_root)
    monkeypatch.setattr(config_mod.config, "runtime_dir", data_root / "runtime")
    monkeypatch.setattr(config_mod.config, "upload_dir", data_root / "uploads")
    monkeypatch.setattr(config_mod.config, "report_dir", data_root / "reports")
    monkeypatch.setattr(config_mod.config, "database_path", data_root / "runtime" / "app.db")
    monkeypatch.setattr(config_mod.config, "system_artifact_dir", data_root / "inspection-systems")
    monkeypatch.setattr(config_mod.config, "log_batch_dir", data_root / "log-batches")
    monkeypatch.setattr(config_mod.config, "template_dir", repo_root / "assets" / "templates")
    monkeypatch.setattr(config_mod.config, "config_path", repo_root / "config" / "report.json")

    db_mod.initialize_database()

    template_path = tmp_path / "ims_template.docx"
    doc = Document()
    table = doc.add_table(rows=6, cols=3)
    table.cell(0, 0).text = "设备名称: IMS-RAW"
    table.cell(1, 0).text = "IP: 10.0.0.1"
    table.cell(4, 1).text = "display version"
    table.cell(5, 1).text = "display device"
    doc.save(template_path)

    locked = [
        {
            "batch_id": "lb-1",
            "version_id": 1,
            "version": 1,
            "system_key": "IMS",
            "display_name": "IMS网络设备",
            "template_path": str(template_path),
            "config": _snapshot("IMS-Core-01"),
            "recipients": [],
        }
    ]

    # 1) 成功生成的锁定版本任务 -> audit_summary 含反查设备名 IMS-Core-01
    prepared_ok = data_root / "uploads" / "job-ok" / "prepared"
    (prepared_ok / "IMS").mkdir(parents=True)
    (prepared_ok / "IMS" / "IMS_10.0.0.1.log").write_text(
        "<IMS-Core-01>display version\nVRP 8\n<IMS-Core-01>display device\nNormal\n",
        encoding="utf-8",
    )
    with db_mod.db_session() as conn:
        user_id = conn.execute("SELECT id FROM users LIMIT 1").fetchone()["id"]
        with conn:
            conn.execute(
                """INSERT INTO jobs (id, user_id, status, progress, input_path, created_at, report_date, selected_systems, locked_versions)
                   VALUES ('job-ok', ?, 'queued', 0, ?, '2026-08-01T00:00:00+08:00', '2026-08-01', '["IMS"]', ?)""",
                (user_id, str(prepared_ok), json.dumps(locked, ensure_ascii=False)),
            )
    process_job("job-ok", user_id)
    with db_mod.db_session() as conn:
        row_ok = conn.execute("SELECT status, audit_summary FROM jobs WHERE id='job-ok'").fetchone()
    assert row_ok["status"] == "completed"
    parsed_ok = json.loads(row_ok["audit_summary"])
    assert len(parsed_ok) == 1
    assert parsed_ok[0]["system_key"] == "IMS"
    assert parsed_ok[0]["matched_count"] == 1
    assert parsed_ok[0]["items"][0]["host"] == "IMS-Core-01"

    # 2) 缺日志目录导致 require_locked_report 抛错转 failed -> 已有 audit_lines 仍落盘/处理不崩
    prepared_fail = data_root / "uploads" / "job-fail" / "prepared"
    prepared_fail.mkdir(parents=True)
    with db_mod.db_session() as conn:
        with conn:
            conn.execute(
                """INSERT INTO jobs (id, user_id, status, progress, input_path, created_at, report_date, selected_systems, locked_versions)
                   VALUES ('job-fail', ?, 'queued', 0, ?, '2026-08-01T00:00:00+08:00', '2026-08-01', '["IMS"]', ?)""",
                (user_id, str(prepared_fail), json.dumps(locked, ensure_ascii=False)),
            )
    process_job("job-fail", user_id)
    with db_mod.db_session() as conn:
        row_fail = conn.execute("SELECT status, audit_summary FROM jobs WHERE id='job-fail'").fetchone()
    assert row_fail["status"] == "failed"
    assert row_fail["audit_summary"] is not None


def test_parse_template_deduplicates_default_names_and_repairs_empty_draft(tmp_path: Path, monkeypatch):
    from backend import config as config_mod
    from backend import db as db_mod
    from backend import inspection_systems as sys_mod
    from core.inspection_docx import validate_snapshot

    repo_root = Path(__file__).resolve().parent.parent
    data_root = tmp_path / "data"
    monkeypatch.setattr(config_mod.config, "data_root", data_root)
    monkeypatch.setattr(config_mod.config, "runtime_dir", data_root / "runtime")
    monkeypatch.setattr(config_mod.config, "upload_dir", data_root / "uploads")
    monkeypatch.setattr(config_mod.config, "report_dir", data_root / "reports")
    monkeypatch.setattr(config_mod.config, "database_path", data_root / "runtime" / "app.db")
    monkeypatch.setattr(config_mod.config, "system_artifact_dir", data_root / "inspection-systems")
    monkeypatch.setattr(config_mod.config, "log_batch_dir", data_root / "log-batches")
    monkeypatch.setattr(config_mod.config, "template_dir", repo_root / "assets" / "templates")
    monkeypatch.setattr(config_mod.config, "config_path", repo_root / "config" / "report.json")

    db_mod.initialize_database()
    sys_mod.bootstrap_from_legacy()

    systems = {item["system_key"]: item for item in sys_mod.list_systems()}
    for key in ("NM1", "NM2"):
        versions = sys_mod.list_versions(systems[key]["id"])
        snap = versions[0]["config"]
        assert len(snap["devices"]) == 19
        validate_snapshot(snap)

    # 模拟历史已损坏的 0 设备 draft，重新启动 bootstrap_from_legacy 应自动修复恢复 19 台设备
    nm1_v1_id = sys_mod.list_versions(systems["NM1"]["id"])[0]["id"]
    with db_mod.db_session() as conn:
        with conn:
            conn.execute(
                "UPDATE inspection_system_versions SET config_json = ? WHERE id = ?",
                (json.dumps({"system_key": "NM1", "display_name": "网管1系统网络设备", "devices": [], "non_command_rules": []}), nm1_v1_id),
            )
    sys_mod.bootstrap_from_legacy()
    repaired = sys_mod.list_versions(systems["NM1"]["id"])[0]["config"]
    assert len(repaired["devices"]) == 19
    assert any(d["name"].startswith("H3C-10.") for d in repaired["devices"])
