"""日志布局识别、精确缺失主机预览、上传清理与双轨审计解析专项测试。"""

from __future__ import annotations

import io
import json
from pathlib import Path
import zipfile

from fastapi import UploadFile

from core.log_layout import (
    _load_template_headers,
    all_known_system_dir_names,
    detect_log_root,
    preview_system_stats,
)
from core.report_service import (
    build_audit_lookup_configs,
    load_config,
    parse_audit_lines,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = REPO_ROOT / "config" / "report.json"
TEMPLATES_DIR = REPO_ROOT / "assets" / "templates"
GOLDEN_AUDIT_PATH = REPO_ROOT / "tests" / "golden" / "audit.txt"


def _builtin_configs() -> dict:
    return load_config(CONFIG_PATH)


# ---------------------------------------------------------------- 1. 日志根目录唯一实现


def test_all_known_system_dir_names_includes_nm_aliases():
    configs = _builtin_configs()
    known = all_known_system_dir_names(list(configs))
    assert {"TOC", "TOB", "5GTob月巡检", "NM1", "NM2", "NM3"} <= known
    assert {"NetMgmt1", "NetMgmt2", "NetMgmt3"} <= known


def test_detect_log_root_shallow_priority_and_nested_latest_date(tmp_path: Path):
    keys = list(_builtin_configs())

    # 1) 浅层优先：base 自身包含系统子目录时，即使深层还有子目录也优先返回 base
    shallow = tmp_path / "shallow"
    (shallow / "TOC").mkdir(parents=True)
    (shallow / "backup" / "2026-08-01" / "GPRS").mkdir(parents=True)
    assert detect_log_root(shallow, keys) == shallow

    # 2) 多层嵌套 + 含 NetMgmt1~3 别名 + 多日期（含非补零日期 2026-7-9 vs 2026-7-24）取同层最新 [-1]
    nested = tmp_path / "nested"
    (nested / "outer" / "2026-7-9" / "TOC").mkdir(parents=True)
    (nested / "outer" / "2026-7-24" / "NetMgmt1").mkdir(parents=True)
    assert detect_log_root(nested, keys) == nested / "outer" / "2026-7-24"


def test_detect_log_root_date_regex_fallback_and_unmatched_none(tmp_path: Path):
    keys = list(_builtin_configs())

    # 1) 无系统子目录时按日期正则兜底取最新 [-1]
    fallback = tmp_path / "fallback"
    (fallback / "random-dir-with-dash").mkdir(parents=True)
    (fallback / "logs_2026-07-20").mkdir(parents=True)
    (fallback / "logs_2026-07-25").mkdir(parents=True)
    assert detect_log_root(fallback, keys) == fallback / "logs_2026-07-25"

    # 2) 既无系统目录也无合法日期目录（普通带连字符目录不应误判）-> 返回 None
    unmatched = tmp_path / "unmatched"
    (unmatched / "foo-bar" / "sub-folder").mkdir(parents=True)
    (unmatched / "foo-bar" / "random.log").write_text("hello\n", encoding="utf-8")
    assert detect_log_root(unmatched, keys) is None


# ---------------------------------------------------------------- 2. Config_* 精准归类与 NetMgmt1~3 防误拆


def test_infer_system_dir_from_config_prefixed_logs(tmp_path: Path):
    from backend.uploads import infer_system_dir_from_log_name

    configs = _builtin_configs()

    # GPRS 主机名精准归入 GPRS（不再一刀切塞进 5GTob月巡检）
    assert (
        infer_system_dir_from_log_name(
            Path("Config_LSNE20E01BHW_10.233.81.197_20260731_203310.log"), configs
        )
        == "GPRS"
    )
    # 主机名本身带下划线的 Softswitch 设备精准归入 Softswitch
    assert (
        infer_system_dir_from_log_name(
            Path("Config_XZ_AL_WG_S5536F_10.233.105.146_20260731_203310.log"), configs
        )
        == "Softswitch"
    )
    # 长短前缀重叠：JZ-5GToB-EOR-01-HW 归入 TOB，JZ-5GTOB-EOR-01 归入 5GTob月巡检
    assert (
        infer_system_dir_from_log_name(
            Path("Config_JZ-5GToB-EOR-01-HW_10.237.1.98_20260731.log"), configs
        )
        == "TOB"
    )
    assert (
        infer_system_dir_from_log_name(
            Path("Config_JZ-5GTOB-EOR-01_10.237.1.98_20260731_203310.log"), configs
        )
        == "5GTob月巡检"
    )
    # 文件名仅带 IP、通过文件内 <Prompt> 识别归属
    prompt_log = tmp_path / "Config_10.241.198.11_20260731.log"
    prompt_log.write_text("<JZ-TOC-EOR01BHW>display version\n", encoding="utf-8")
    assert infer_system_dir_from_log_name(prompt_log, configs) == "TOC"

    # 未知主机名兜底归入 5GTob月巡检
    assert (
        infer_system_dir_from_log_name(
            Path("Config_UnknownSwitch_10.99.99.99_20260731.log"), configs
        )
        == "5GTob月巡检"
    )
    # NetMgmt 别名文件名前缀识别
    assert infer_system_dir_from_log_name(Path("NetMgmt2_SW01_20260731.log"), configs) == "NM2"


def test_sort_loose_logs_protects_netmgmt_dirs_and_sorts_loose_files(tmp_path: Path):
    from backend.uploads import sort_loose_logs

    configs = _builtin_configs()
    date_root = tmp_path / "2026-07-31"
    for idx in (1, 2, 3):
        nm_dir = date_root / f"NetMgmt{idx}"
        nm_dir.mkdir(parents=True)
        (nm_dir / f"NM{idx}_Switch01_20260731.log").write_text("<SW01>dis ver\n", encoding="utf-8")

    # 散落在日期根目录下的 Config_* 与 summary
    (date_root / "Config_LSCE01BHW_10.233.81.53_20260731.log").write_text(
        "<LSCE01BHW>dis ver\n", encoding="utf-8"
    )
    (date_root / "Config_JZ-5GTOB-EOR-02_10.237.1.99_20260731.log").write_text(
        "<JZ-5GTOB-EOR-02>dis ver\n", encoding="utf-8"
    )
    (date_root / "Collection_summary_20260731.log").write_text("summary\n", encoding="utf-8")

    sort_loose_logs(tmp_path, configs)

    # NetMgmt1~3 保持原位，绝不拆出 NetMgmt1/NM1/... 子目录
    for idx in (1, 2, 3):
        assert (date_root / f"NetMgmt{idx}" / f"NM{idx}_Switch01_20260731.log").is_file()
        assert not (date_root / f"NetMgmt{idx}" / f"NM{idx}").exists()

    # 散落文件精准归入各自系统目录，summary 原地保留不乱移
    assert (date_root / "GPRS" / "Config_LSCE01BHW_10.233.81.53_20260731.log").is_file()
    assert (date_root / "5GTob月巡检" / "Config_JZ-5GTOB-EOR-02_10.237.1.99_20260731.log").is_file()
    assert (date_root / "Collection_summary_20260731.log").is_file()


# ---------------------------------------------------------------- 3. missing_hosts 与 unconfigured_hosts 预览


def test_preview_system_stats_detects_missing_even_when_actual_exceeds_expected(tmp_path: Path):
    configs = _builtin_configs()
    log_root = tmp_path / "2026-07-31"

    # 1) 5GTob月巡检（expected=4, monthly=True）：故意放 6 份日志（actual=6 > expected=4），
    #    但前 3 台设备重复采集、第 4 台 LW-5GToB-EOR-04 (10.237.2.99) 漏采；
    #    且第 3 台使用模板名+IP（不含 LW- 前缀），验证 monthly 模板表头 @lru_cache 回退命中！
    monthly_dir = log_root / "5GTob月巡检"
    monthly_dir.mkdir(parents=True)
    samples = [
        ("Config_JZ-5GTOB-EOR-01_10.237.1.98_1.log", "<JZ-5GToB-EOR-01>dis ver\n"),
        ("Config_JZ-5GTOB-EOR-01_10.237.1.98_2.log", "<JZ-5GToB-EOR-01>dis ver\n"),
        ("Config_JZ-5GTOB-EOR-02_10.237.1.99_1.log", "<JZ-5GToB-EOR-02>dis ver\n"),
        ("Config_JZ-5GTOB-EOR-02_10.237.1.99_2.log", "<JZ-5GToB-EOR-02>dis ver\n"),
        # 文件名和提示符都不含 LW-5GToB-EOR-03，靠月检模板表头 IP 10.237.2.98 回退命中
        ("Config_Device3_10.237.2.98_1.log", "<UnknownPrompt>dis ver\n"),
        ("Config_Device3_10.237.2.98_2.log", "<UnknownPrompt>dis ver\n"),
    ]
    for filename, content in samples:
        (monthly_dir / filename).write_text(content, encoding="utf-8")

    # 2) GPRS：仅放第 12 台（文件名不含 LSCE06BHW，靠常规模板表头 IP 10.241.91.255 命中）
    gprs_dir = log_root / "GPRS"
    gprs_dir.mkdir(parents=True)
    (gprs_dir / "GPRS_HW-GPRS-NE40E-X8-02-10.241.91.255_20260724.log").write_text(
        "中文注释填充" * 800 + "\n<HW-GPRS-NE40E-X8-02>display version\n",
        encoding="gb18030",
    )

    # 3) NetMgmt1（NM1 无 hosts 清单）：放 3 份设备日志 + 1 份 summary
    nm1_dir = log_root / "NetMgmt1"
    nm1_dir.mkdir(parents=True)
    for i in range(1, 4):
        (nm1_dir / f"NM1_SW0{i}_20260731.log").write_text(f"<SW0{i}>dis ver\n", encoding="utf-8")
    (nm1_dir / "NM1_summary_20260731.log").write_text("summary\n", encoding="utf-8")

    _load_template_headers.cache_clear()
    stats = preview_system_stats(log_root, configs, templates_dir=TEMPLATES_DIR)
    first_cache_info = _load_template_headers.cache_info()
    assert first_cache_info.misses >= 2

    # 再次调用应命中 @lru_cache 零新增 miss
    stats_again = preview_system_stats(log_root, configs, templates_dir=TEMPLATES_DIR)
    second_cache_info = _load_template_headers.cache_info()
    assert second_cache_info.misses == first_cache_info.misses
    assert second_cache_info.hits > first_cache_info.hits
    assert stats_again == stats

    by_key = {item.key: item for item in stats}

    monthly_stat = by_key["5GTob月巡检"]
    assert monthly_stat.monthly is True
    assert monthly_stat.unconfigured_hosts is False
    assert monthly_stat.expected == 4
    assert monthly_stat.actual == 6
    assert monthly_stat.missing_hosts == ["LW-5GToB-EOR-04"]
    assert monthly_stat.missing == 1

    gprs_stat = by_key["GPRS"]
    assert gprs_stat.monthly is False
    assert gprs_stat.expected == 12
    assert gprs_stat.actual == 1
    assert "LSCE06BHW" not in gprs_stat.missing_hosts
    assert len(gprs_stat.missing_hosts) == 11
    assert gprs_stat.missing == 11

    nm1_stat = by_key["NM1"]
    assert nm1_stat.unconfigured_hosts is True
    assert nm1_stat.expected == 3
    assert nm1_stat.actual == 3
    assert nm1_stat.missing == 0
    assert nm1_stat.missing_hosts == []

    nm2_stat = by_key["NM2"]
    assert nm2_stat.unconfigured_hosts is True
    assert nm2_stat.expected == 0
    assert nm2_stat.actual == 0
    assert nm2_stat.missing == 0
    assert nm2_stat.missing_hosts == []


# ---------------------------------------------------------------- 4. 上传清理 input/ 与旧缓存兼容


def test_save_uploads_cleans_input_dir_and_moves_logs(tmp_path: Path):
    from backend import upload_sessions
    from backend.uploads import save_uploads

    job_dir = tmp_path / "u-test-001"
    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w") as zf:
        zf.writestr(
            "2026-07-31/NetMgmt1/NM1_SW01_20260731.log",
            "<SW01>display version\n",
        )
    zip_buf.seek(0)
    loose_buf = io.BytesIO(b"<JZ-TOC-EOR01BHW>display version\n")

    uploads = [
        UploadFile(filename="batch.zip", file=zip_buf),
        UploadFile(
            filename="2026-07-31/Config_JZ-TOC-EOR01BHW_10.241.198.11_20260731.log",
            file=loose_buf,
        ),
    ]
    prepared_dir = save_uploads(job_dir, uploads)

    assert prepared_dir == job_dir / "prepared"
    # input/ 已被彻底清理，.zip 也不残留
    assert not (job_dir / "input").exists()
    assert not list(job_dir.rglob("*.zip"))
    # 日志均已正确就位并完成智能归类
    assert (prepared_dir / "2026-07-31" / "NetMgmt1" / "NM1_SW01_20260731.log").is_file()
    assert (
        prepared_dir
        / "2026-07-31"
        / "TOC"
        / "Config_JZ-TOC-EOR01BHW_10.241.198.11_20260731.log"
    ).is_file()

    preview = upload_sessions.analyze("u-test-001", prepared_dir)
    payload = preview.to_payload(_builtin_configs())
    sys_map = {item["key"]: item for item in payload["systems"]}
    assert sys_map["TOC"]["actual"] == 1
    assert sys_map["TOC"]["missing"] == 17
    assert len(sys_map["TOC"]["missing_hosts"]) == 17
    assert sys_map["NM1"]["unconfigured_hosts"] is True
    assert sys_map["5GTob月巡检"]["monthly"] is True

    # 验证旧版缓存 preview_json 缺少新字段时的默认值补齐
    legacy_payload = {
        "upload_id": "u-legacy",
        "systems": [
            {"key": "5GTob月巡检", "expected": 4, "actual": 0, "missing": 4, "has_logs": False},
            {"key": "NM1", "expected": 2, "actual": 2, "missing": 0, "has_logs": True},
        ],
    }
    normalized = upload_sessions.normalize_preview_payload(legacy_payload, _builtin_configs())
    assert normalized["systems"][0]["monthly"] is True
    assert normalized["systems"][0]["unconfigured_hosts"] is False
    assert normalized["systems"][0]["missing_hosts"] == []
    assert normalized["systems"][1]["monthly"] is False
    assert normalized["systems"][1]["unconfigured_hosts"] is True
    assert normalized["systems"][1]["missing_hosts"] == []


# ---------------------------------------------------------------- 5. parse_audit_lines 双轨解析


def test_parse_audit_lines_builtin_golden_and_error_lines():
    configs = _builtin_configs()
    lines = GOLDEN_AUDIT_PATH.read_text(encoding="utf-8").splitlines()
    # 附加一个无日志的空系统标题，确认不会产出空壳分组
    lines_with_empty = [*lines, "", "=== 西藏移动5GToB（华为） ==="]

    groups = parse_audit_lines(lines_with_empty, configs)
    assert len(groups) == 9
    by_key = {group["system_key"]: group for group in groups}

    # SMS 第 6 台在模板里写的是型号 Ruijie S5760C-48GT4XS-X，反查后 host 必须补齐真实设备名
    sms = by_key["SMS"]
    assert sms["display_name"] == "短信系统网络设备"
    assert sms["matched_count"] == 7
    assert sms["failed_count"] == 1
    failed_item = next(item for item in sms["items"] if item["index"] == 6)
    assert failed_item == {
        "index": 6,
        "ok": False,
        "status": "failed",
        "ip": "10.233.45.224",
        "host": "XZYD_JINZHU_ISMG_SW-2_E04",
        "template_host": "Ruijie S5760C-48GT4XS-X",
        "log_file": "",
        "via": "",
        "raw": "× [06] 匹配失败 (IP:10.233.45.224, Host:Ruijie S5760C-48GT4XS-X)",
    }

    # NM1 无 hosts 配置，应从 via / 文件名提取主机名与 IP
    nm1 = by_key["NM1"]
    assert nm1["matched_count"] == 19
    assert nm1["failed_count"] == 0
    assert nm1["items"][0]["host"] == "5G-DPI-JZ305-A10-SWCE6881-01"
    assert nm1["items"][7]["ip"] == "10.241.93.24"
    assert nm1["items"][7]["host"] == "B17-HW"


def test_parse_audit_lines_dual_track_locked_versions_and_errors():
    base_configs = _builtin_configs()
    locked_versions = [
        {
            "system_key": "TOB_",
            "display_name": "TOB动态月巡检",
            "version": 2,
            "config": {
                "system_key": "TOB_",
                "display_name": "TOB动态月巡检",
                "devices": [
                    # table_index=1 -> 对应 enumerate(doc.tables, 1) 的槽位 [02]
                    {"order": 1, "name": "DYN-EOR-01", "ip": "10.88.1.1", "table_index": 1},
                    {"order": 2, "name": "DYN-EOR-02", "ip": "10.88.1.2", "table_index": 2},
                ],
            },
        }
    ]
    lookup = build_audit_lookup_configs(base_configs, locked_versions)
    audit_lines = [
        "× 进程池不可用，转为串行生成 (PermissionError)",
        "",
        "=== TOB动态月巡检 ===",
        "× 日志读取失败 broken_10.88.1.9.log: I/O error",
        "√ [02] 命中 TOB__DYN-EOR-01.log via 设备名全等(RAW-PROMPT-01)",
        "× [03] 匹配失败 (IP:10.88.1.2, Host:CE8861-MODEL)",
        "× TOC: 找不到模板 TOC_Template.docx",
    ]

    groups = parse_audit_lines(audit_lines, lookup)
    by_key = {group["system_key"]: group for group in groups}
    assert set(by_key) == {"TOB_", "TOC"}

    tob_dyn = by_key["TOB_"]
    assert tob_dyn["display_name"] == "TOB动态月巡检"
    assert tob_dyn["matched_count"] == 1
    assert tob_dyn["failed_count"] == 2
    assert tob_dyn["items"][0]["status"] == "error"
    assert tob_dyn["items"][0]["log_file"] == "broken_10.88.1.9.log"

    matched = tob_dyn["items"][1]
    assert matched["index"] == 2
    assert matched["status"] == "matched"
    assert matched["host"] == "DYN-EOR-01"
    assert matched["template_host"] == "RAW-PROMPT-01"
    assert matched["ip"] == "10.88.1.1"

    failed = tob_dyn["items"][2]
    assert failed["index"] == 3
    assert failed["status"] == "failed"
    assert failed["host"] == "DYN-EOR-02"
    assert failed["template_host"] == "CE8861-MODEL"
    assert failed["ip"] == "10.88.1.2"

    toc_err = by_key["TOC"]
    assert toc_err["display_name"] == "TOC系统网络设备"
    assert toc_err["matched_count"] == 0
    assert toc_err["failed_count"] == 1
    assert toc_err["items"][0]["status"] == "error"
    assert "找不到模板" in toc_err["items"][0]["via"]


def test_builtin_process_job_persists_audit_summary_and_get_upload_backfills_legacy(
    tmp_path: Path, monkeypatch
):
    import asyncio
    from starlette.requests import Request
    from backend import config as config_mod
    from backend import db as db_mod
    from backend.jobs import process_job
    from backend.routes.uploads import api_get_upload

    data_root = tmp_path / "data"
    monkeypatch.setattr(config_mod.config, "data_root", data_root)
    monkeypatch.setattr(config_mod.config, "runtime_dir", data_root / "runtime")
    monkeypatch.setattr(config_mod.config, "upload_dir", data_root / "uploads")
    monkeypatch.setattr(config_mod.config, "report_dir", data_root / "reports")
    monkeypatch.setattr(config_mod.config, "database_path", data_root / "runtime" / "app.db")
    monkeypatch.setattr(config_mod.config, "system_artifact_dir", data_root / "inspection-systems")
    monkeypatch.setattr(config_mod.config, "log_batch_dir", data_root / "log-batches")
    monkeypatch.setattr(config_mod.config, "template_dir", TEMPLATES_DIR)
    monkeypatch.setattr(config_mod.config, "config_path", CONFIG_PATH)
    monkeypatch.setattr(config_mod.config, "max_job_workers", 1)
    monkeypatch.setattr(config_mod.config, "local_mode", True)

    db_mod.initialize_database()
    with db_mod.db_session() as conn:
        user_id = conn.execute(
            "SELECT id FROM users WHERE username = ?", (config_mod.LOCAL_USERNAME,)
        ).fetchone()["id"]
        # 写入一条旧版缺少新字段的 upload_sessions 记录，校验 GET /api/uploads/{id} 补默认值
        legacy_json = json.dumps(
            {
                "upload_id": "u-old-cache",
                "log_root_label": "2026-07-24",
                "detected": True,
                "log_file_count": 1,
                "suggested_report_date": "2026-07-24",
                "systems": [
                    {
                        "key": "5GTob月巡检",
                        "display_name": "西藏移动5GToB（华为）",
                        "expected": 4,
                        "actual": 1,
                        "missing": 3,
                        "has_logs": True,
                        "output_name_template": "x.docx",
                    },
                    {
                        "key": "NM1",
                        "display_name": "网管1系统网络设备",
                        "expected": 1,
                        "actual": 1,
                        "missing": 0,
                        "has_logs": True,
                        "output_name_template": "y.docx",
                    },
                ],
            },
            ensure_ascii=False,
        )
        with conn:
            conn.execute(
                """INSERT INTO upload_sessions (id, user_id, root_path, preview_json, created_at, expires_at)
                   VALUES ('u-old-cache', ?, ?, ?, '2026-07-24T00:00:00+08:00', '2099-01-01T00:00:00+08:00')""",
                (user_id, str(data_root / "uploads" / "_staging" / "u-old-cache" / "prepared"), legacy_json),
            )

    req = Request({"type": "http", "method": "GET", "path": "/api/uploads/u-old-cache", "headers": []})
    resp = asyncio.run(api_get_upload(req, "u-old-cache"))
    resp_body = json.loads(resp.body.decode("utf-8"))
    old_by_key = {item["key"]: item for item in resp_body["systems"]}
    assert old_by_key["5GTob月巡检"]["monthly"] is True
    assert old_by_key["5GTob月巡检"]["unconfigured_hosts"] is False
    assert old_by_key["5GTob月巡检"]["missing_hosts"] == []
    assert old_by_key["NM1"]["unconfigured_hosts"] is True

    # 验证内置系统（非锁定版本）process_job 使用 core.log_layout.detect_log_root 并持久化 audit_summary
    prepared = data_root / "uploads" / "job-builtin" / "prepared" / "nested" / "2026-07-31" / "5GTob月巡检"
    prepared.mkdir(parents=True)
    (prepared / "Config_JZ-5GTOB-EOR-01_10.237.1.98_20260731.log").write_text(
        "<JZ-5GToB-EOR-01>Display version\nVRP Version 8\n",
        encoding="utf-8",
    )
    with db_mod.db_session() as conn:
        with conn:
            conn.execute(
                """INSERT INTO jobs (id, user_id, status, progress, input_path, created_at, report_date, selected_systems)
                   VALUES ('job-builtin', ?, 'queued', 0, ?, '2026-07-31T00:00:00+08:00', '2026-07-31', '["5GTob月巡检"]')""",
                (user_id, str(data_root / "uploads" / "job-builtin" / "prepared")),
            )

    process_job("job-builtin", user_id)
    with db_mod.db_session() as conn:
        job_row = conn.execute(
            "SELECT status, log_root, audit_summary FROM jobs WHERE id = 'job-builtin'"
        ).fetchone()
    assert job_row["status"] == "completed"
    assert job_row["log_root"].endswith("nested/2026-07-31")
    audit_summary = json.loads(job_row["audit_summary"])
    assert len(audit_summary) == 1
    assert audit_summary[0]["system_key"] == "5GTob月巡检"
    assert audit_summary[0]["matched_count"] == 1
    assert audit_summary[0]["failed_count"] == 3
    failed_hosts = [item["host"] for item in audit_summary[0]["items"] if not item["ok"]]
    assert failed_hosts == ["JZ-5GToB-EOR-02", "LW-5GToB-EOR-03", "LW-5GToB-EOR-04"]
