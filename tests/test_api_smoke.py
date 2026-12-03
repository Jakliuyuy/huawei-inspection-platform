"""API 冒烟：端点存在性、鉴权边界、响应契约。

目的不是覆盖业务逻辑，而是在拆分 server.py 的几十个提交里，
自动发现"路由搬丢了"和"响应字段改了"——1494 行里 30 个端点靠人眼数不现实。

注意：server.py 在**模块导入时**执行 build_config()，所以环境变量必须
在 import server 之前设好。整个模块共用一个临时 DATA_ROOT，绝不碰真实数据。

SMTP 相关环境变量一律不设 —— 发信端点会直接返回 400，
测试在物理上不可能把邮件发出去。
"""

from __future__ import annotations

import io
import os
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent

ADMIN_USER = "smoke-admin"
ADMIN_PASS = "smoke-password-123456"


@pytest.fixture(scope="module")
def app_module():
    """在隔离的 DATA_ROOT 下导入 server，并跑完 startup。"""
    tmp_root = Path(tempfile.mkdtemp(prefix="smoke-data-"))
    saved_env = dict(os.environ)
    saved_server = sys.modules.pop("server", None)

    os.environ.update(
        DATA_ROOT=str(tmp_root),
        SECURE_COOKIES="false",
        DEFAULT_ADMIN_USERNAME=ADMIN_USER,
        DEFAULT_ADMIN_PASSWORD=ADMIN_PASS,
        MAX_JOB_WORKERS="1",  # 走串行分支，避免测试里起进程池
        RETENTION_DAYS="30",
        # 显式置空而非 pop：防止 backend.config 的 load_dotenv(.env) 把宿主真实线上 SMTP 凭据读进来
        SMTP_USERNAME="",
        SMTP_PASSWORD="",
    )

    sys.path.insert(0, str(REPO_ROOT))
    saved_smtp: tuple[str, str] | None = None
    try:
        import backend.config as app_config  # noqa: PLC0415

        saved_smtp = (app_config.SMTP_USERNAME, app_config.SMTP_PASSWORD)
        app_config.SMTP_USERNAME = ""
        app_config.SMTP_PASSWORD = ""
        import server  # noqa: PLC0415

        yield server
    finally:
        if saved_smtp is not None and "backend.config" in sys.modules:
            sys.modules["backend.config"].SMTP_USERNAME = saved_smtp[0]
            sys.modules["backend.config"].SMTP_PASSWORD = saved_smtp[1]
        sys.modules.pop("server", None)
        if saved_server is not None:
            sys.modules["server"] = saved_server
        os.environ.clear()
        os.environ.update(saved_env)
        shutil.rmtree(tmp_root, ignore_errors=True)


@pytest.fixture(scope="module")
def client(app_module):
    from fastapi.testclient import TestClient

    with TestClient(app_module.app) as c:  # with 触发 startup
        yield c


@pytest.fixture(scope="module")
def admin(client):
    r = client.post("/api/auth/login", json={"username": ADMIN_USER, "password": ADMIN_PASS})
    assert r.status_code == 200, r.text
    return client


def _tiny_log_zip() -> bytes:
    """一个最小的合法上传：单系统单设备。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "2026-07-24/TOC/TOC_JZ-TOC-EOR01BHW_10.0.0.1.log",
            "<JZ-TOC-EOR01BHW>display version\nHuawei Versatile Routing Platform\n",
        )
    return buf.getvalue()


# ---------------------------------------------------------------- 鉴权边界


def test_health_is_public(client):
    assert client.get("/api/health").status_code == 200


@pytest.mark.parametrize(
    "method,path",
    [
        ("get", "/api/auth/me"),
        ("put", "/api/auth/password"),
        ("get", "/api/announcements"),  # 曾经完全无鉴权，已修
        ("get", "/api/jobs"),
        ("get", "/api/email-config"),
        ("get", "/api/admin/users"),
        ("get", "/api/admin/jobs"),
        ("get", "/api/admin/audits"),
        ("get", "/api/admin/reports/dates"),
        ("get", "/api/admin/system-configs"),
    ],
)
def test_endpoints_require_auth(client, method, path):
    client.cookies.clear()
    assert getattr(client, method)(path).status_code == 401, f"{path} 未要求登录"


def test_login_rejects_bad_password(client):
    client.cookies.clear()
    r = client.post("/api/auth/login", json={"username": ADMIN_USER, "password": "wrong"})
    assert r.status_code == 401


def test_login_sets_session_and_me_works(admin):
    r = admin.get("/api/auth/me")
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == ADMIN_USER
    assert body["is_admin"] is True


# ---------------------------------------------------------------- 响应契约


def test_me_contract(admin):
    assert set(admin.get("/api/auth/me").json()) >= {
        "id", "username", "is_admin", "role_label", "created_at", "last_login_at",
    }


def test_jobs_page_contract(admin):
    body = admin.get("/api/jobs").json()
    assert set(body) >= {"items", "page", "page_size", "total", "total_pages", "stats"}
    assert set(body["stats"]) >= {"total", "active", "completed", "failed"}


def test_announcement_contract(admin):
    assert "content" in admin.get("/api/announcements").json()


def test_admin_listing_contracts(admin):
    assert isinstance(admin.get("/api/admin/users").json(), list)
    assert set(admin.get("/api/admin/audits").json()) >= {
        "items", "page", "page_size", "total", "total_pages",
    }
    assert isinstance(admin.get("/api/admin/reports/dates").json(), list)


# ---------------------------------------------------------------- 任务生命周期


@pytest.fixture(scope="module")
def plain_user(admin, client):
    """一个非管理员账号，登录后的独立 client。"""
    admin.post(
        "/api/admin/users",
        json={"username": "plain-user", "password": "plain-password-1", "is_admin": False},
    )  # 已存在时返回 400，无妨
    other = type(client)(client.app)
    assert other.post(
        "/api/auth/login", json={"username": "plain-user", "password": "plain-password-1"}
    ).status_code == 200
    return other


def _make_upload(cli) -> dict:
    r = cli.post("/api/uploads", files={"files": ("logs.zip", _tiny_log_zip(), "application/zip")})
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture(scope="module")
def upload_preview(admin) -> dict:
    """给只读用例共用的一份上传；不要用它建任务（建任务会消费掉它）。"""
    return _make_upload(admin)


@pytest.fixture
def fresh_upload(admin) -> dict:
    """每个用例独享一份，供会消费 upload_id 的校验用例使用。"""
    return _make_upload(admin)


def test_upload_preview_contract(upload_preview):
    assert set(upload_preview) >= {
        "upload_id", "log_root_label", "detected", "log_file_count",
        "suggested_report_date", "systems",
    }
    by_key = {s["key"]: s for s in upload_preview["systems"]}
    assert set(by_key) == {"TOC", "TOB", "5GTob月巡检", "GPRS", "Softswitch", "SMS", "IntelligentNet", "NM1", "NM2", "NM3"}
    assert set(by_key["TOC"]) >= {
        "key", "display_name", "expected", "actual", "missing", "has_logs", "output_name_template",
    }
    # zip 里只放了一个 TOC 日志
    assert by_key["TOC"]["actual"] == 1 and by_key["TOC"]["has_logs"] is True
    assert by_key["GPRS"]["actual"] == 0 and by_key["GPRS"]["has_logs"] is False


def test_upload_preview_is_refetchable(admin, upload_preview):
    r = admin.get(f"/api/uploads/{upload_preview['upload_id']}")
    assert r.status_code == 200
    assert r.json()["upload_id"] == upload_preview["upload_id"]


def test_loose_logs_in_zip_are_sorted_into_system_dir(admin):
    """zip 里散落的 Config_* 日志（无系统子目录）也能归属到 5GTob月巡检。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "2026-07-31/Collection_summary_20260731_203310.log",
            "Collection started\n",
        )
        zf.writestr(
            "2026-07-31/Config_JZ-5GTOB-EOR-01_10.237.1.98_20260731_203310.log",
            "<JZ-5GTOB-EOR-01>display version\nHuawei VRP\n",
        )
    r = admin.post("/api/uploads", files={"files": ("2026-07-31.zip", buf.getvalue(), "application/zip")})
    assert r.status_code == 200, r.text
    by_key = {s["key"]: s for s in r.json()["systems"]}
    stat = by_key["5GTob月巡检"]
    assert stat["actual"] == 1 and stat["has_logs"] is True
    # summary 不算设备日志，不能污染计数
    assert sum(s["actual"] for s in r.json()["systems"]) == 1


def test_upload_is_owner_scoped(plain_user, upload_preview):
    assert plain_user.get(f"/api/uploads/{upload_preview['upload_id']}").status_code == 404


def test_systems_listing(admin):
    body = admin.get("/api/systems").json()
    assert len(body["systems"]) == 10
    assert set(body["systems"][0]) >= {
        "key",
        "display_name",
        "host_count",
        "output_name_template",
        "monthly",
        "unconfigured_hosts",
    }
    by_key = {item["key"]: item for item in body["systems"]}
    assert by_key["5GTob月巡检"]["monthly"] is True
    assert by_key["5GTob月巡检"]["unconfigured_hosts"] is False
    assert by_key["TOC"]["monthly"] is False
    assert by_key["NM1"]["unconfigured_hosts"] is True


def test_legacy_systems_bootstrap_as_drafts(admin):
    body = admin.get("/api/admin/inspection-systems").json()
    assert len(body["systems"]) == 10
    assert {item["status"] for item in body["systems"]} == {"draft"}
    system = body["systems"][0]
    versions = admin.get(f"/api/admin/inspection-systems/{system['id']}/versions").json()["versions"]
    assert versions[0]["version"] == 1 and versions[0]["is_current"] is False


def test_build_generates_admin_only_vbs(admin, plain_user):
    system = admin.get("/api/admin/inspection-systems").json()["systems"][0]
    version = admin.get(f"/api/admin/inspection-systems/{system['id']}/versions").json()["versions"][0]
    built = admin.post(f"/api/admin/system-drafts/{version['id']}/build")
    assert built.status_code == 200 and built.json()["status"] == "built"
    assert built.json()["vbs_sha256"]
    assert admin.get(f"/api/admin/system-drafts/{version['id']}/files/vbs").status_code == 200
    assert plain_user.get(f"/api/admin/system-drafts/{version['id']}/files/vbs").status_code == 403
    assert admin.post(f"/api/admin/system-drafts/{version['id']}/publish").status_code == 409


@pytest.fixture(scope="module")
def created_job(admin) -> str:
    own = _make_upload(admin)
    r = admin.post(
        "/api/jobs",
        json={
            "upload_id": own["upload_id"],
            "systems": ["TOC"],
            "report_date": "2026-07-24",
        },
    )
    assert r.status_code == 200, r.text
    job_id = r.json()["job_id"]
    assert job_id
    return job_id


def test_create_job_records_scope_and_date(admin, created_job):
    body = admin.get(f"/api/jobs/{created_job}").json()
    assert body["report_date"] == "2026-07-24"
    assert body["selected_systems"] == ["TOC"]


def test_create_job_rejects_unknown_system(admin, fresh_upload):
    r = admin.post(
        "/api/jobs",
        json={"upload_id": fresh_upload["upload_id"], "systems": ["NoSuchSystem"]},
    )
    assert r.status_code == 400 and "NoSuchSystem" in r.json()["detail"]


def test_create_job_rejects_bad_date(admin, fresh_upload):
    r = admin.post(
        "/api/jobs",
        json={"upload_id": fresh_upload["upload_id"], "report_date": "2026/07/24"},
    )
    assert r.status_code == 400


def test_create_job_rejects_unknown_upload(admin):
    r = admin.post("/api/jobs", json={"upload_id": "u-does-not-exist"})
    assert r.status_code == 404


def test_json_endpoints_reject_malformed_body(admin):
    """非法请求体应得到 400，而不是未捕获异常导致的 500。"""
    r = admin.post("/api/jobs", content=b"\xfb\xfc not json", headers={"content-type": "application/json"})
    assert r.status_code == 400


def test_job_detail_contract(admin, created_job):
    body = admin.get(f"/api/jobs/{created_job}").json()
    assert set(body) >= {
        "id", "status", "status_label", "progress", "status_detail",
        "created_at", "username", "generated_files", "timeline",
        "bundle_available", "error_message",
    }
    assert body["id"] == created_job


def test_job_appears_in_listing(admin, created_job):
    ids = [j["id"] for j in admin.get("/api/jobs").json()["items"]]
    assert created_job in ids


def test_unknown_job_is_404(admin):
    assert admin.get("/api/jobs/does-not-exist").status_code == 404


# ---------------------------------------------------------------- 越权


def test_non_admin_cannot_reach_admin_endpoints(plain_user):
    for path in (
        "/api/admin/users",
        "/api/admin/jobs",
        "/api/admin/audits",
        "/api/admin/system-configs",
    ):
        assert plain_user.get(path).status_code == 403, f"{path} 未拦截非管理员"


def test_non_owner_cannot_read_others_job(plain_user, created_job):
    assert plain_user.get(f"/api/jobs/{created_job}").status_code == 403


# ---------------------------------------------------------------- 发信安全


def test_send_email_blocked_without_smtp_config(admin, created_job):
    """SMTP 未配置时必须直接 400——这是自动化测试永不发信的保险丝。"""
    r = admin.post(
        f"/api/jobs/{created_job}/send-email",
        json={"files": [{"name": "x.docx", "recipients": ["a@example.com"]}]},
    )
    assert r.status_code == 400


# ---------------------------------------------------------------- 路径穿越


@pytest.mark.parametrize(
    "payload",
    [
        "../../runtime/app.db",
        "../../../.env",
        "/app/.env",
        "C:/Windows/win.ini",
        "..\\..\\runtime\\app.db",
        "....//....//runtime/app.db",
        "%2e%2e%2fapp.db",
        "report.docx.zip",  # 非 .docx 后缀
        "not-in-whitelist.docx",  # 后缀对但不在 generated_files 里
    ],
)
def test_report_path_resolution_rejects_traversal(app_module, payload):
    """锁住已修复的任意文件读取漏洞（发邮件附件路径）。"""
    import json as _json

    from fastapi import HTTPException

    from backend.paths import resolve_job_report_path

    job = {
        "output_path": str(REPO_ROOT / "data" / "reports" / "20260727-001"),
        "generated_files": _json.dumps(["TOC2026-07-24日巡检报告.docx"]),
    }
    with pytest.raises(HTTPException) as exc:
        resolve_job_report_path(job, payload)
    assert exc.value.status_code in (400, 403)


@pytest.mark.parametrize(
    "payload,expected",
    [
        ("../../runtime/app.db", "app.db"),  # 目录成分被剥掉，落回 base 内
        ("/etc/passwd", "passwd"),
        ("a/../../../x", "x"),
        ("report.docx", "report.docx"),
    ],
)
def test_resolve_within_strips_directory_components(payload, expected):
    from backend.paths import resolve_within

    got = resolve_within(Path("data/reports/20260727-001"), payload)
    assert got is not None and got.name == expected


@pytest.mark.parametrize("payload", ["..", "", "."])
def test_resolve_within_rejects_non_files(payload):
    from backend.paths import resolve_within

    assert resolve_within(Path("data/reports/20260727-001"), payload) is None


def test_report_path_resolution_accepts_whitelisted_name(app_module):
    import json as _json

    from backend.paths import resolve_job_report_path

    name = "TOC2026-07-24日巡检报告.docx"
    job = {
        "output_path": str(REPO_ROOT / "data" / "reports" / "20260727-001"),
        "generated_files": _json.dumps([name]),
    }
    assert resolve_job_report_path(job, name).name == name


def test_nginx_download_response_leaves_content_length_to_nginx(app_module, tmp_path, monkeypatch):
    from starlette.requests import Request

    from backend.config import config
    from backend.downloads import build_download_response

    report_dir = tmp_path / "reports"
    report_dir.mkdir()
    report = report_dir / "巡检报告.docx"
    report.write_bytes(b"report-content")
    monkeypatch.setattr(config, "report_dir", report_dir)
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/jobs/job-1/download",
            "headers": [(b"x-forwarded-for", b"203.0.113.1")],
        }
    )

    response = build_download_response(request, report, report.name)

    assert response.headers["x-accel-redirect"].endswith("/%E5%B7%A1%E6%A3%80%E6%8A%A5%E5%91%8A.docx")
    assert "content-length" not in response.headers


# ---------------------------------------------------------------- 2.0 扩展 API 与存储一致性


def test_admin_system_configs_contract(admin):
    r = admin.get("/api/admin/system-configs")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["smtp_configured"] is False
    assert body["total_systems"] == 10
    assert body["templates_ready"] == 10
    assert body["total_hosts"] > 0

    by_key = {item["key"]: item for item in body["systems"]}
    toc = by_key["TOC"]
    assert toc["is_english_name"] is True
    assert toc["monthly"] is False
    assert toc["template_exists"] is True
    assert toc["template_size"]
    assert toc["host_count"] == 18
    assert toc["unconfigured_hosts"] is False
    assert [h["index"] for h in toc["hosts"]] == list(range(1, 19))
    assert toc["host_names"][0] == "JZ-TOC-EOR01BHW"
    assert len(toc["recipients"]) >= 1

    monthly = by_key["5GTob月巡检"]
    assert monthly["monthly"] is True
    assert [h["index"] for h in monthly["hosts"]] == [4, 5, 6, 7]

    nm1 = by_key["NM1"]
    assert nm1["unconfigured_hosts"] is True
    assert nm1["host_count"] == 0
    assert nm1["dir_aliases"] == ["NM1", "NetMgmt1"]


def test_change_password_preserves_current_session_and_clears_others(admin, client, monkeypatch):
    from backend.config import config

    username = "pwd-rotate-user"
    init_pwd = "InitPass123!"
    next_pwd = "NextPass456!"
    r_create = admin.post(
        "/api/admin/users",
        json={"username": username, "password": init_pwd, "is_admin": False},
    )
    assert r_create.status_code == 200, r_create.text

    device_a = type(client)(client.app)
    device_b = type(client)(client.app)
    assert device_a.post("/api/auth/login", json={"username": username, "password": init_pwd}).status_code == 200
    assert device_b.post("/api/auth/login", json={"username": username, "password": init_pwd}).status_code == 200

    # 旧密码错误、过短密码、相同密码均返回 400
    assert device_a.put(
        "/api/auth/password", json={"old_password": "WrongPassword!", "new_password": next_pwd}
    ).status_code == 400
    assert device_a.put(
        "/api/auth/password", json={"old_password": init_pwd, "new_password": "   short  "}
    ).status_code == 400
    assert device_a.put(
        "/api/auth/password", json={"old_password": init_pwd, "new_password": init_pwd}
    ).status_code == 400

    # 本地免登录模式下禁止改密
    monkeypatch.setattr(config, "local_mode", True)
    assert device_a.put(
        "/api/auth/password", json={"old_password": init_pwd, "new_password": next_pwd}
    ).status_code == 400
    monkeypatch.setattr(config, "local_mode", False)

    # 正常修改密码：保留当前设备 Cookie，踢出其他设备会话
    ok_res = device_a.put(
        "/api/auth/password", json={"old_password": init_pwd, "new_password": next_pwd}
    )
    assert ok_res.status_code == 200 and ok_res.json() == {"ok": True}
    assert device_a.get("/api/auth/me").status_code == 200
    assert device_b.get("/api/auth/me").status_code == 401

    # 旧密码失效、新密码可登录，且审计已记录 password_changed
    fresh_cli = type(client)(client.app)
    assert fresh_cli.post("/api/auth/login", json={"username": username, "password": init_pwd}).status_code == 401
    assert fresh_cli.post("/api/auth/login", json={"username": username, "password": next_pwd}).status_code == 200

    audits = admin.get("/api/admin/audits", params={"action": "password_changed", "username": username}).json()
    assert audits["total"] >= 1
    assert audits["items"][0]["action"] == "password_changed"


def test_job_serializer_names_sizes_and_legacy_audit_fallback(admin, app_module):
    import json as _json

    from backend.config import config, now_local
    from backend.db import db_session

    legacy_job_id = "20260720-901"
    dyn_job_id = "20260720-902"
    out_legacy = config.report_dir / legacy_job_id
    out_dyn = config.report_dir / dyn_job_id
    out_legacy.mkdir(parents=True, exist_ok=True)
    out_dyn.mkdir(parents=True, exist_ok=True)

    doc_file = out_legacy / "TOC2026-07-20日巡检报告.docx"
    doc_file.write_bytes(b"PK\x03\x04dummy-docx-payload-123456")
    (out_legacy / "audit_matching_result.txt").write_text(
        "\n".join(
            [
                "=== TOC系统网络设备 ===",
                "√ [01] 命中 TOC_JZ-TOC-EOR01BHW_10.0.0.1.log via 文件同IP(10.0.0.1)",
                "× [02] 匹配失败 (IP:10.0.0.2, Host:CE6850)",
                "=== GPRS系统网络设备 ===",
            ]
        ),
        encoding="utf-8",
    )

    locked_versions = [
        {
            "batch_id": "batch-dyn-1",
            "version_id": 99,
            "version": 2,
            "system_key": "IMS_CORE",
            "display_name": "IMS核心网巡检",
            "config": {
                "devices": [
                    {"order": 1, "table_index": 0, "name": "LS-IMS-SBC01", "ip": "10.88.1.10"},
                ]
            },
            "recipients": [],
        }
    ]
    (out_dyn / "audit_matching_result.txt").write_text(
        "\n".join(
            [
                "=== IMS核心网巡检 ===",
                "× [01] 匹配失败 (IP:10.88.1.10, Host:SBC_TEMPLATE)",
            ]
        ),
        encoding="utf-8",
    )

    admin_id = admin.get("/api/auth/me").json()["id"]
    ts = now_local().isoformat()
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    created_at, finished_at, generated_files, report_date, selected_systems, audit_summary
                ) VALUES (?, ?, 'completed', 100, '完成', '', ?, ?, ?, ?, '2026-07-20', ?, NULL)
                """,
                (
                    legacy_job_id,
                    admin_id,
                    str(out_legacy),
                    ts,
                    ts,
                    _json.dumps([str(doc_file)], ensure_ascii=False),
                    _json.dumps(["TOC"], ensure_ascii=False),
                ),
            )
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    created_at, finished_at, generated_files, report_date, selected_systems,
                    locked_versions, audit_summary
                ) VALUES (?, ?, 'failed', 100, '失败', '', ?, ?, ?, '[]', '2026-07-21', ?, ?, NULL)
                """,
                (
                    dyn_job_id,
                    admin_id,
                    str(out_dyn),
                    ts,
                    ts,
                    _json.dumps(["IMS_CORE"], ensure_ascii=False),
                    _json.dumps(locked_versions, ensure_ascii=False),
                ),
            )

    # 列表接口不携带重负载 audit_summary，但返回中文名与文件大小
    listing = admin.get("/api/jobs", params={"q": legacy_job_id}).json()
    assert listing["total"] == 1
    list_item = listing["items"][0]
    assert list_item["selected_system_names"] == ["TOC系统网络设备"]
    assert list_item["audit_summary"] is None
    assert list_item["generated_files"][0]["size_bytes"] == len(b"PK\x03\x04dummy-docx-payload-123456")
    assert list_item["generated_files"][0]["size"]

    # 详情接口对 audit_summary=NULL 的历史任务实时回退解析 audit_matching_result.txt
    detail = admin.get(f"/api/jobs/{legacy_job_id}").json()
    assert detail["selected_system_names"] == ["TOC系统网络设备"]
    groups = detail["audit_summary"]
    assert isinstance(groups, list) and len(groups) == 1
    toc_group = groups[0]
    assert toc_group["system_key"] == "TOC"
    assert toc_group["matched_count"] == 1
    assert toc_group["failed_count"] == 1
    assert toc_group["items"][0]["status"] == "matched"
    assert toc_group["items"][0]["host"] == "JZ-TOC-EOR01BHW"
    assert toc_group["items"][1]["status"] == "failed"
    assert toc_group["items"][1]["host"] == "JZ-TOC-EOR02BHW"
    assert toc_group["items"][1]["template_host"] == "CE6850"

    # 动态版本任务中文名映射与审计设备名反查
    dyn_detail = admin.get(f"/api/jobs/{dyn_job_id}").json()
    assert dyn_detail["selected_system_names"] == ["IMS核心网巡检"]
    dyn_groups = dyn_detail["audit_summary"]
    assert isinstance(dyn_groups, list) and len(dyn_groups) == 1
    assert dyn_groups[0]["system_key"] == "IMS_CORE"
    assert dyn_groups[0]["items"][0]["host"] == "LS-IMS-SBC01"


def test_jobs_and_audits_filtering_contracts(admin, plain_user):
    from backend.audit import record_audit

    # 非法 status 参数返回 400
    assert admin.get("/api/jobs", params={"status": "unknown_state"}).status_code == 400
    assert admin.get("/api/admin/jobs", params={"status": "invalid"}).status_code == 400

    all_page = admin.get("/api/jobs").json()
    baseline_stats = all_page["stats"]
    assert baseline_stats["total"] >= 2

    failed_page = admin.get("/api/admin/jobs", params={"status": "failed"}).json()
    assert failed_page["total"] == baseline_stats["failed"]
    assert failed_page["stats"] == baseline_stats  # stats 保持全量统计恒定
    assert all(item["status"] == "failed" for item in failed_page["items"])

    # 按动态系统名检索 locked_versions，且验证 LIKE 通配符转义
    dyn_search = admin.get("/api/jobs", params={"q": "IMS核心网"}).json()
    assert any(item["id"] == "20260720-902" for item in dyn_search["items"])
    wildcard_search = admin.get("/api/jobs", params={"q": "100%_not_exist"}).json()
    assert wildcard_search["total"] == 0

    # 普通用户严格隔离
    assert plain_user.get("/api/jobs", params={"q": "20260720-901"}).json()["total"] == 0

    # 审计筛选与 27 类标准动作枚举并集
    admin_id = admin.get("/api/auth/me").json()["id"]
    record_audit(admin_id, "custom_ops_probe", "特殊字符检索_100%_锚点")
    audit_page = admin.get(
        "/api/admin/audits",
        params={"action": "custom_ops_probe", "q": "100%_锚点"},
    ).json()
    assert audit_page["total"] == 1
    assert audit_page["items"][0]["action"] == "custom_ops_probe"
    actions = audit_page["actions"]
    assert isinstance(actions, list) and len(actions) >= 28
    assert {
        "login",
        "password_changed",
        "system_version_published",
        "log_batch_created",
        "report_deleted",
        "custom_ops_probe",
    }.issubset(set(actions))


def test_delete_single_archived_report_syncs_job_bundle(admin):
    import json as _json

    from backend.config import LOCAL_TZ, config, now_local
    from backend.db import db_session
    from backend.reports import sync_job_report_files
    from backend.storage import create_bundle

    job_id = "20260722-903"
    report_date = "2026-07-22"
    out_dir = config.report_dir / job_id
    out_dir.mkdir(parents=True, exist_ok=True)

    doc1 = out_dir / "TOC2026-07-22日巡检报告.docx"
    doc2 = out_dir / "GPRS系统网络设备2026-07-22日巡检报告.docx"
    audit_txt = out_dir / "audit_matching_result.txt"
    doc1.write_bytes(b"PK\x03\x04toc-report")
    doc2.write_bytes(b"PK\x03\x04gprs-report")
    audit_txt.write_text(
        "=== TOC系统网络设备 ===\n√ [01] 命中 TOC_JZ-TOC-EOR01BHW_10.0.0.1.log via 文件同IP(10.0.0.1)\n",
        encoding="utf-8",
    )
    bundle_path = out_dir / f"{job_id}.zip"
    create_bundle(out_dir, bundle_path)

    me = admin.get("/api/auth/me").json()
    created_at = now_local().isoformat()
    generated = [str(doc1), str(doc2)]
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    bundle_path, created_at, finished_at, generated_files, report_date, selected_systems
                ) VALUES (?, ?, 'completed', 100, '完成', '', ?, ?, ?, ?, ?, ?, '["TOC","GPRS"]')
                """,
                (
                    job_id,
                    me["id"],
                    str(out_dir),
                    str(bundle_path),
                    created_at,
                    created_at,
                    _json.dumps(generated, ensure_ascii=False),
                    report_date,
                ),
            )
            sync_job_report_files(
                conn,
                job_id=job_id,
                user_id=me["id"],
                username=me["username"],
                report_date=report_date,
                generated_files=generated,
                created_at=created_at,
                local_tz=LOCAL_TZ,
            )

    # 1) 删除第 1 份报告后：zip 原子重打，仅剩 doc2 与 audit_matching_result.txt
    del1 = admin.delete(f"/api/admin/reports/{job_id}/{doc1.name}")
    assert del1.status_code == 200, del1.text
    assert bundle_path.is_file()
    assert not (out_dir / f"{job_id}.zip.tmp").exists()
    with zipfile.ZipFile(bundle_path) as zf:
        names = set(zf.namelist())
    assert doc1.name not in names
    assert doc2.name in names
    assert "audit_matching_result.txt" in names

    detail_after_1 = admin.get(f"/api/jobs/{job_id}").json()
    assert detail_after_1["bundle_available"] is True
    assert [f["name"] for f in detail_after_1["generated_files"]] == [doc2.name]

    # 2) 删除最后 1 份报告后：zip 删除、bundle_path 置空，但保留 audit_matching_result.txt
    del2 = admin.delete(f"/api/admin/reports/{job_id}/{doc2.name}")
    assert del2.status_code == 200, del2.text
    assert not bundle_path.exists()
    assert audit_txt.is_file()

    detail_after_2 = admin.get(f"/api/jobs/{job_id}").json()
    assert detail_after_2["bundle_available"] is False
    assert detail_after_2["bundle_download_url"] is None
    assert detail_after_2["generated_files"] == []
    assert detail_after_2["audit_summary"] and detail_after_2["audit_summary"][0]["system_key"] == "TOC"
    assert admin.get("/api/admin/reports/files", params={"date": report_date, "user": me["username"]}).json() == []


def test_rollback_script_default_and_restore_db_modes(tmp_path):
    import sqlite3
    import subprocess

    script_path = REPO_ROOT / "scripts" / "rollback.sh"
    assert script_path.is_file() and os.access(script_path, os.X_OK)

    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    app_dir = tmp_path / "app"
    runtime_dir = app_dir / "data" / "runtime"
    backup_root = tmp_path / "backups"
    runtime_dir.mkdir(parents=True)
    backup_root.mkdir(parents=True)

    (app_dir / ".env").write_text("PORT=8080\nAPP_IMAGE=huawei-inspection-backend:newsha\n", encoding="utf-8")

    # 初始化升级前快照库与升级后运行库
    snap_db = backup_root / "latest-before-upgrade.db"
    with sqlite3.connect(snap_db) as conn:
        conn.execute("CREATE TABLE marker (val TEXT)")
        conn.execute("INSERT INTO marker VALUES ('before-upgrade')")
    live_db = runtime_dir / "app.db"
    with sqlite3.connect(live_db) as conn:
        conn.execute("CREATE TABLE marker (val TEXT)")
        conn.execute("INSERT INTO marker VALUES ('after-upgrade')")

    docker_stub = fake_bin / "docker"
    docker_stub.write_text(
        "#!/usr/bin/env bash\n"
        "if [[ \"$1\" == \"image\" && \"$2\" == \"inspect\" ]]; then\n"
        "  [[ \"$3\" == \"huawei-inspection-backend:rollback-85c2f25\" ]] && exit 0 || exit 1\n"
        "fi\n"
        "if [[ \"$1\" == \"inspect\" ]]; then\n"
        "  echo 'huawei-inspection-backend:rollback-85c2f25 | ImageID=sha256:928bfc122841'\n"
        "  exit 0\n"
        "fi\n"
        "exit 0\n",
        encoding="utf-8",
    )
    docker_stub.chmod(0o755)

    curl_stub = fake_bin / "curl"
    curl_stub.write_text("#!/usr/bin/env bash\nprintf '{\"status\":\"ok\"}'\n", encoding="utf-8")
    curl_stub.chmod(0o755)

    env = {
        **os.environ,
        "PATH": f"{fake_bin}:{os.environ['PATH']}",
        "APP_DIR": str(app_dir),
        "BACKUP_ROOT": str(backup_root),
    }

    # 1) 默认模式：主标签不存在时自动回落 rollback-85c2f25，且保留最新数据库内容
    res1 = subprocess.run([str(script_path)], env=env, capture_output=True, text=True, check=True)
    assert "rollback-85c2f25" in res1.stdout
    assert "APP_IMAGE=huawei-inspection-backend:rollback-85c2f25" in (app_dir / ".env").read_text(encoding="utf-8")
    with sqlite3.connect(live_db) as conn:
        assert conn.execute("SELECT val FROM marker").fetchone()[0] == "after-upgrade"

    # 2) 快照恢复模式：保留 app.db.before-rollback-* 现场并恢复快照内容
    res2 = subprocess.run([str(script_path), "--restore-db"], env=env, capture_output=True, text=True, check=True)
    assert "回退成功" in res2.stdout
    scene_files = list(runtime_dir.glob("app.db.before-rollback-*"))
    assert len(scene_files) == 1
    with sqlite3.connect(scene_files[0]) as conn:
        assert conn.execute("SELECT val FROM marker").fetchone()[0] == "after-upgrade"
    with sqlite3.connect(live_db) as conn:
        assert conn.execute("SELECT val FROM marker").fetchone()[0] == "before-upgrade"
