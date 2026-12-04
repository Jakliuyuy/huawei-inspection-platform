"""TOB 每周五自动附带生成周巡检报告及邮件白名单核心单测。

注意：本模块刻意不在顶层导入 backend.config/backend.jobs/backend.mail，
避免抢在 test_api_smoke.py 设置隔离 DATA_ROOT 前加载宿主配置。
"""

from __future__ import annotations

from pathlib import Path

from docx import Document
import pytest

from backend.email_service import get_system_recipients_for_file
from core.report_service import (
    is_friday_date,
    load_config,
    process_system,
    report_file_names,
    tob_weekly_report_file_name,
    weekly_date_range,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = REPO_ROOT / "config" / "report.json"
TEMPLATES_DIR = REPO_ROOT / "assets" / "templates"


def _make_tob_log_dir(tmp_path: Path) -> Path:
    log_root = tmp_path / "logs"
    tob_dir = log_root / "TOB"
    tob_dir.mkdir(parents=True)
    (tob_dir / "TOB_CDFW101BHW-10.241.119.110_20260904_110000.log").write_text(
        "<CDFW101BHW>display version\nHuawei Versatile Routing Platform Software\n"
        "<CDFW101BHW>display device\nSlot 1 Normal\n",
        encoding="utf-8",
    )
    return log_root


def _extract_table_snapshot(doc: Document) -> list[list[list[str]]]:
    return [
        [[cell.text for cell in row.cells] for row in table.rows]
        for table in doc.tables
    ]


@pytest.mark.parametrize(
    ("target_date", "expected_friday", "expected_range"),
    [
        ("2026-09-03", False, None),
        ("2026-09-04", True, "2026-8.31-9.4"),
        ("2026-09-11", True, "2026-9.7-9.11"),
        ("2026-12-04", True, "2026-11.30-12.4"),
        ("2026-01-02", True, "2025.12.29-2026.1.2"),
        ("2026-09-05", False, None),
        ("not-a-date", False, None),
    ],
)
def test_friday_detection_and_weekly_range(
    target_date: str,
    expected_friday: bool,
    expected_range: str | None,
) -> None:
    assert is_friday_date(target_date) is expected_friday
    configs = load_config(CONFIG_PATH)
    tob_info = configs["TOB"]
    toc_info = configs["TOC"]
    monthly_info = configs["5GTob月巡检"]

    if expected_friday:
        assert weekly_date_range(target_date) == expected_range
        assert tob_weekly_report_file_name("TOB", tob_info, target_date) == (
            f"TOB{expected_range}周巡检报告.docx"
        )
        assert report_file_names("TOB", tob_info, target_date) == [
            f"TOB{target_date}日巡检报告.docx",
            f"TOB{expected_range}周巡检报告.docx",
        ]
    else:
        assert tob_weekly_report_file_name("TOB", tob_info, target_date) is None
        assert report_file_names("TOB", tob_info, target_date) == [
            f"TOB{target_date}日巡检报告.docx"
        ]

    # 其他系统（如 TOC、5GTob月巡检）周五不会生成周巡检报告
    assert tob_weekly_report_file_name("TOC", toc_info, target_date) is None
    assert tob_weekly_report_file_name("5GTob月巡检", monthly_info, target_date) is None


def test_tob_friday_generates_both_daily_and_weekly_reports(tmp_path: Path) -> None:
    configs = load_config(CONFIG_PATH)
    log_root = _make_tob_log_dir(tmp_path)
    out_dir = tmp_path / "out_friday"
    out_dir.mkdir()

    _, files = process_system(
        "TOB",
        configs["TOB"],
        log_root,
        out_dir,
        "2026-09-04",
        configs,
        TEMPLATES_DIR,
    )

    names = [Path(f).name for f in files]
    assert names == [
        "TOB2026-09-04日巡检报告.docx",
        "TOB2026-8.31-9.4周巡检报告.docx",
    ]

    daily_doc = Document(out_dir / "TOB2026-09-04日巡检报告.docx")
    weekly_doc = Document(out_dir / "TOB2026-8.31-9.4周巡检报告.docx")

    daily_headings = [p.text.strip() for p in daily_doc.paragraphs[:5] if p.text.strip()]
    weekly_headings = [p.text.strip() for p in weekly_doc.paragraphs[:5] if p.text.strip()]
    assert daily_headings == ["TOB网络设备", "TOB网络设备2026-09-04日巡检报告"]
    assert weekly_headings == ["TOB网络设备", "TOB网络设备2026-8.31-9.4周巡检报告"]

    # 所有巡检表格内容必须完全一致
    assert _extract_table_snapshot(daily_doc) == _extract_table_snapshot(weekly_doc)


def test_tob_non_friday_generates_only_daily_report(tmp_path: Path) -> None:
    configs = load_config(CONFIG_PATH)
    log_root = _make_tob_log_dir(tmp_path)
    out_dir = tmp_path / "out_thursday"
    out_dir.mkdir()

    _, files = process_system(
        "TOB",
        configs["TOB"],
        log_root,
        out_dir,
        "2026-09-03",
        configs,
        TEMPLATES_DIR,
    )

    assert [Path(f).name for f in files] == ["TOB2026-09-03日巡检报告.docx"]


def test_tob_cross_year_friday_weekly_report(tmp_path: Path) -> None:
    configs = load_config(CONFIG_PATH)
    log_root = _make_tob_log_dir(tmp_path)
    out_dir = tmp_path / "out_cross_year"
    out_dir.mkdir()

    _, files = process_system(
        "TOB",
        configs["TOB"],
        log_root,
        out_dir,
        "2026-01-02",
        configs,
        TEMPLATES_DIR,
    )

    assert [Path(f).name for f in files] == [
        "TOB2026-01-02日巡检报告.docx",
        "TOB2025.12.29-2026.1.2周巡检报告.docx",
    ]
    weekly_doc = Document(out_dir / "TOB2025.12.29-2026.1.2周巡检报告.docx")
    weekly_headings = [p.text.strip() for p in weekly_doc.paragraphs[:5] if p.text.strip()]
    assert weekly_headings == ["TOB网络设备", "TOB网络设备2025.12.29-2026.1.2周巡检报告"]


def test_tob_weekly_recipients_match_tob_including_overrides() -> None:
    weekly_file = "TOB2026-8.31-9.4周巡检报告.docx"
    daily_file = "TOB2026-09-04日巡检报告.docx"

    assert get_system_recipients_for_file(CONFIG_PATH, weekly_file) == (
        get_system_recipients_for_file(CONFIG_PATH, daily_file)
    )
    overrides = {"TOB": ["ops-tob@example.com"]}
    assert get_system_recipients_for_file(
        CONFIG_PATH, weekly_file, overrides=overrides
    ) == ["ops-tob@example.com"]
