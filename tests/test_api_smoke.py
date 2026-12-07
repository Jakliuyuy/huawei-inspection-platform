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
        ("get", "/api/admin/email-settings"),
        ("put", "/api/admin/email-settings"),
        ("put", "/api/admin/email-settings/cc"),
        ("put", "/api/admin/email-settings/body"),
        ("post", "/api/admin/email-settings/test"),
        ("put", "/api/admin/system-configs/TOC/recipients"),
        ("put", "/api/admin/users/1/role"),
        ("put", "/api/admin/users/1/status"),
        ("delete", "/api/admin/users/1"),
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
        "/api/admin/email-settings",
    ):
        assert plain_user.get(path).status_code == 403, f"{path} 未拦截非管理员"

    assert plain_user.put("/api/admin/email-settings", json={"host": "smtp.163.com"}).status_code == 403
    assert plain_user.put("/api/admin/email-settings/cc", json={"cc_recipients": ["cc@example.com"]}).status_code == 403
    assert plain_user.put("/api/admin/email-settings/body", json={"body_template": "hello"}).status_code == 403
    assert plain_user.post("/api/admin/email-settings/test", json={}).status_code == 403
    assert plain_user.put(
        "/api/admin/system-configs/TOC/recipients", json={"recipients": ["a@example.com"]}
    ).status_code == 403
    assert plain_user.put("/api/admin/users/1/role", json={"is_admin": True}).status_code == 403
    assert plain_user.put("/api/admin/users/1/status", json={"is_active": False}).status_code == 403
    assert plain_user.delete("/api/admin/users/1").status_code == 403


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


# ---------------------------------------------------------------- 管理员 SMTP / 白名单 / 完整用户管理


def test_admin_smtp_settings_lifecycle_and_realtime_send(admin, plain_user, app_module, monkeypatch):
    import json as _json

    import backend.mail_settings as mail_settings
    import backend.routes.email as email_route
    from backend.config import config, now_local
    from backend.db import db_session

    # 初始未配置状态
    initial = admin.get("/api/admin/email-settings")
    assert initial.status_code == 200, initial.text
    init_body = initial.json()
    assert "password" not in init_body
    assert init_body["has_password"] is False
    assert init_body["configured"] is False
    assert init_body["source"] == "unconfigured"

    # 参数校验：空 host、非法端口、非法邮箱均返回 400
    assert admin.put("/api/admin/email-settings", json={"host": "", "port": 465}).status_code == 400
    assert admin.put("/api/admin/email-settings", json={"host": "smtp.163.com", "port": 70000}).status_code == 400
    assert admin.put(
        "/api/admin/email-settings",
        json={"host": "smtp.163.com", "port": 465, "username": "not-an-email"},
    ).status_code == 400

    # 为发信联动准备一个已生成 TOC 报告的普通用户任务
    plain_me = plain_user.get("/api/auth/me").json()
    job_id = "20260725-smtp-1"
    out_dir = config.report_dir / job_id
    out_dir.mkdir(parents=True, exist_ok=True)
    toc_doc = out_dir / "TOC2026-07-25日巡检报告.docx"
    toc_doc.write_bytes(b"PK\x03\x04toc-smtp-test")
    ts = now_local().isoformat()
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    created_at, finished_at, generated_files, report_date, selected_systems
                ) VALUES (?, ?, 'completed', 100, '完成', '', ?, ?, ?, ?, '2026-07-25', '["TOC"]')
                """,
                (job_id, plain_me["id"], str(out_dir), ts, ts, _json.dumps([str(toc_doc)], ensure_ascii=False)),
            )

    try:
        # 1) 管理员在线保存 SMTP 配置：返回脱敏结果（绝无明文 password），且 system-configs 联动为已配置
        saved = admin.put(
            "/api/admin/email-settings",
            json={
                "host": "smtp.163.com",
                "port": 465,
                "username": "sender@163.com",
                "password": "auth-secret-code-1",
                "from_name": "巡检云平台测试",
            },
        )
        assert saved.status_code == 200, saved.text
        body = saved.json()
        assert "password" not in body
        assert body["host"] == "smtp.163.com"
        assert body["port"] == 465
        assert body["username"] == "sender@163.com"
        assert body["from_name"] == "巡检云平台测试"
        assert body["has_password"] is True
        assert body["configured"] is True
        assert body["source"] == "database"
        assert body["updated_by"] == ADMIN_USER
        assert body["updated_at"]

        assert admin.get("/api/admin/system-configs").json()["smtp_configured"] is True

        # 2) 留空 password 仅改 from_name：保留已保存的旧授权码
        updated = admin.put(
            "/api/admin/email-settings",
            json={
                "host": "smtp.163.com",
                "port": 465,
                "username": "sender@163.com",
                "password": "",
                "from_name": "华为巡检平台V2",
            },
        )
        assert updated.status_code == 200
        assert updated.json()["has_password"] is True
        assert updated.json()["from_name"] == "华为巡检平台V2"
        eff = mail_settings.get_effective_smtp_config("smtp.139.com", 465, "", "", "默认")
        assert eff["password"] == "auth-secret-code-1"

        # 3) 测试 SMTP 连通与发测试信（mock SMTP_SSL，绝不真实联网）
        smtp_calls: list[dict] = []

        class FakeSMTPSSL:
            def __init__(self, host, port, context=None, timeout=None):
                self.record = {"host": host, "port": port, "timeout": timeout, "sent": []}
                smtp_calls.append(self.record)

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

            def login(self, username, password):
                self.record["username"] = username
                self.record["password"] = password

            def sendmail(self, from_addr, to_addrs, msg_str):
                self.record["sent"].append((from_addr, to_addrs, msg_str))
                return {}

        monkeypatch.setattr(mail_settings.smtplib, "SMTP_SSL", FakeSMTPSSL)

        # 不传 password 自动使用数据库已保存授权码，仅测试登录
        t1 = admin.post("/api/admin/email-settings/test", json={})
        assert t1.status_code == 200, t1.text
        assert t1.json()["ok"] is True
        assert smtp_calls[-1]["username"] == "sender@163.com"
        assert smtp_calls[-1]["password"] == "auth-secret-code-1"
        assert smtp_calls[-1]["sent"] == []

        # 传测试收件邮箱发一封测试邮件
        t2 = admin.post(
            "/api/admin/email-settings/test",
            json={"test_recipient": "verify@example.com"},
        )
        assert t2.status_code == 200, t2.text
        assert len(smtp_calls[-1]["sent"]) == 1
        assert smtp_calls[-1]["sent"][0][1] == ["verify@example.com"]

        # 非法测试收件邮箱返回 400
        assert admin.post(
            "/api/admin/email-settings/test",
            json={"test_recipient": "bad-email"},
        ).status_code == 400

        # 4) 实时发信生效：routes.email 模块级 SMTP_* 仍为空，但发信使用数据库刚保存的凭据
        sent_captured: list[dict] = []

        def fake_send_emails(smtp_host, smtp_port, username, password, from_name, messages):
            sent_captured.append(
                {
                    "host": smtp_host,
                    "port": smtp_port,
                    "username": username,
                    "password": password,
                    "from_name": from_name,
                    "messages": messages,
                }
            )
            return [{"ok": True, "refused": [], "error": ""} for _ in messages]

        monkeypatch.setattr(email_route, "send_emails", fake_send_emails)
        suggestions = plain_user.get(f"/api/jobs/{job_id}/email-suggestions").json()["suggestions"]
        allowed_recipient = suggestions[0]["recipients"][0]

        send_res = plain_user.post(
            f"/api/jobs/{job_id}/send-email",
            json={"files": [{"name": toc_doc.name, "recipients": [allowed_recipient]}]},
        )
        assert send_res.status_code == 200, send_res.text
        assert len(sent_captured) == 1
        assert sent_captured[0]["host"] == "smtp.163.com"
        assert sent_captured[0]["username"] == "sender@163.com"
        assert sent_captured[0]["password"] == "auth-secret-code-1"
        assert sent_captured[0]["from_name"] == "华为巡检平台V2"

        # 5) clear_password=True 清空授权码后，发信回到未配置拦截（400）
        cleared = admin.put(
            "/api/admin/email-settings",
            json={
                "host": "smtp.163.com",
                "port": 465,
                "username": "sender@163.com",
                "clear_password": True,
                "from_name": "华为巡检平台V2",
            },
        )
        assert cleared.status_code == 200
        assert cleared.json()["has_password"] is False
        assert cleared.json()["configured"] is False
        assert plain_user.post(
            f"/api/jobs/{job_id}/send-email",
            json={"files": [{"name": toc_doc.name, "recipients": [allowed_recipient]}]},
        ).status_code == 400

        # 6) 恢复环境变量默认后，monkeypatch routes.email.SMTP_* 依然 100% 生效
        reset_res = admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        assert reset_res.status_code == 200
        assert reset_res.json()["source"] == "unconfigured"
        assert reset_res.json()["configured"] is False

        monkeypatch.setattr(email_route, "SMTP_HOST", "smtp.fallback.test")
        monkeypatch.setattr(email_route, "SMTP_USERNAME", "env-sender@example.com")
        monkeypatch.setattr(email_route, "SMTP_PASSWORD", "env-secret")
        send_env = plain_user.post(
            f"/api/jobs/{job_id}/send-email",
            json={"files": [{"name": toc_doc.name, "recipients": [allowed_recipient]}]},
        )
        assert send_env.status_code == 200, send_env.text
        assert sent_captured[-1]["host"] == "smtp.fallback.test"
        assert sent_captured[-1]["username"] == "env-sender@example.com"
        assert sent_captured[-1]["password"] == "env-secret"
    finally:
        admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        admin.delete(f"/api/admin/jobs/{job_id}")


def test_admin_system_recipient_overrides_and_user_whitelist_enforcement(
    admin, plain_user, app_module, monkeypatch
):
    import json as _json

    import backend.routes.email as email_route
    from backend.config import config, now_local
    from backend.db import db_session

    plain_me = plain_user.get("/api/auth/me").json()
    job_id = "20260725-wl-1"
    out_dir = config.report_dir / job_id
    out_dir.mkdir(parents=True, exist_ok=True)
    toc_doc = out_dir / "TOC2026-07-25日巡检报告.docx"
    toc_doc.write_bytes(b"PK\x03\x04toc-wl-test")
    ts = now_local().isoformat()
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    created_at, finished_at, generated_files, report_date, selected_systems
                ) VALUES (?, ?, 'completed', 100, '完成', '', ?, ?, ?, ?, '2026-07-25', '["TOC"]')
                """,
                (job_id, plain_me["id"], str(out_dir), ts, ts, _json.dumps([str(toc_doc)], ensure_ascii=False)),
            )

    monkeypatch.setattr(email_route, "SMTP_USERNAME", "wl-sender@example.com")
    monkeypatch.setattr(email_route, "SMTP_PASSWORD", "wl-secret")
    monkeypatch.setattr(
        email_route,
        "send_emails",
        lambda **kwargs: [{"ok": True, "refused": [], "error": ""} for _ in kwargs["messages"]],
    )

    try:
        # 未知系统返回 404，非法邮箱返回 400
        assert admin.put(
            "/api/admin/system-configs/NoSuchSys/recipients", json={"recipients": ["a@example.com"]}
        ).status_code == 404
        assert admin.put(
            "/api/admin/system-configs/TOC/recipients", json={"recipients": ["not-an-email"]}
        ).status_code == 400

        # 记录 report.json 默认白名单
        before_cfg = admin.get("/api/admin/system-configs").json()
        toc_before = next(item for item in before_cfg["systems"] if item["key"] == "TOC")
        default_toc_recipients = list(toc_before["default_recipients"])
        assert toc_before["recipients"] == default_toc_recipients
        assert toc_before["recipients_overridden"] is False

        # 1) 管理员修改 TOC 白名单（含重复项自动去重）
        r_upd = admin.put(
            "/api/admin/system-configs/TOC/recipients",
            json={"recipients": ["ops-a@example.com", "ops-b@example.com", "ops-a@example.com"]},
        )
        assert r_upd.status_code == 200, r_upd.text
        assert r_upd.json() == {
            "ok": True,
            "system_key": "TOC",
            "recipients": ["ops-a@example.com", "ops-b@example.com"],
            "recipients_overridden": True,
        }

        # system-configs 实时反映覆写与默认值
        after_cfg = admin.get("/api/admin/system-configs").json()
        toc_after = next(item for item in after_cfg["systems"] if item["key"] == "TOC")
        assert toc_after["recipients"] == ["ops-a@example.com", "ops-b@example.com"]
        assert toc_after["default_recipients"] == default_toc_recipients
        assert toc_after["recipients_overridden"] is True

        # 普通用户发信建议实时同步为管理员设定的白名单
        sugg = plain_user.get(f"/api/jobs/{job_id}/email-suggestions").json()["suggestions"]
        assert sugg == [{"name": toc_doc.name, "recipients": ["ops-a@example.com", "ops-b@example.com"]}]

        # 普通用户从白名单里删减只发一人 -> 放行 200
        ok_send = plain_user.post(
            f"/api/jobs/{job_id}/send-email",
            json={"files": [{"name": toc_doc.name, "recipients": ["ops-a@example.com"]}]},
        )
        assert ok_send.status_code == 200, ok_send.text

        # 普通用户尝试越权添加未在当前白名单中的外部邮箱 -> 403
        blocked_ext = plain_user.post(
            f"/api/jobs/{job_id}/send-email",
            json={"files": [{"name": toc_doc.name, "recipients": ["ops-a@example.com", "evil@outside.com"]}]},
        )
        assert blocked_ext.status_code == 403

        # 2) 管理员刻意清空 TOC 白名单为 []：不回退 report.json 默认值，普通用户发信全部 403
        r_empty = admin.put("/api/admin/system-configs/TOC/recipients", json={"recipients": []})
        assert r_empty.status_code == 200
        assert r_empty.json()["recipients"] == []
        assert r_empty.json()["recipients_overridden"] is True
        assert plain_user.get(f"/api/jobs/{job_id}/email-suggestions").json()["suggestions"][0]["recipients"] == []
        assert plain_user.post(
            f"/api/jobs/{job_id}/send-email",
            json={"files": [{"name": toc_doc.name, "recipients": ["ops-a@example.com"]}]},
        ).status_code == 403

        # 3) 恢复默认白名单
        r_reset = admin.put("/api/admin/system-configs/TOC/recipients", json={"reset": True})
        assert r_reset.status_code == 200
        assert r_reset.json()["recipients"] == default_toc_recipients
        assert r_reset.json()["recipients_overridden"] is False
        assert plain_user.get(f"/api/jobs/{job_id}/email-suggestions").json()["suggestions"][0]["recipients"] == (
            default_toc_recipients
        )

        # 4) 中文 sys_key（5GTob月巡检）也能正常覆写与恢复
        r_cn = admin.put(
            "/api/admin/system-configs/5GTob月巡检/recipients",
            json={"recipients": ["monthly@example.com"]},
        )
        assert r_cn.status_code == 200 and r_cn.json()["recipients"] == ["monthly@example.com"]
        assert admin.put("/api/admin/system-configs/5GTob月巡检/recipients", json={"reset": True}).status_code == 200
    finally:
        admin.put("/api/admin/system-configs/TOC/recipients", json={"reset": True})
        admin.put("/api/admin/system-configs/5GTob月巡检/recipients", json={"reset": True})
        admin.delete(f"/api/admin/jobs/{job_id}")


def test_admin_user_management_role_status_delete_and_guards(admin, client, app_module):
    import json as _json

    from backend.config import LOCAL_USERNAME, config, now_local
    from backend.db import db_session
    from backend.security import hash_password

    admin_me = admin.get("/api/auth/me").json()
    assert admin_me["is_active"] is True

    # 1) 创建用户密码不足 8 位返 400
    assert admin.post(
        "/api/admin/users",
        json={"username": "short-pwd-user", "password": "1234567", "is_admin": False},
    ).status_code == 400

    # 创建两个测试用户：一个用来验证角色切换/停用/删除，一个用来验证有关联任务时返 409
    assert admin.post(
        "/api/admin/users",
        json={"username": "u-lifecycle", "password": "UserPass123!", "is_admin": False},
    ).status_code == 200
    assert admin.post(
        "/api/admin/users",
        json={"username": "u-with-job", "password": "UserPass123!", "is_admin": False},
    ).status_code == 200

    users = {u["username"]: u for u in admin.get("/api/admin/users").json()}
    u_life = users["u-lifecycle"]
    u_job = users["u-with-job"]
    assert u_life["is_active"] is True and u_life["job_count"] == 0
    assert u_job["is_active"] is True and u_job["job_count"] == 0

    # 2) 防呆保护：不能修改自己角色、不能停用自己、不能删除自己
    assert admin.put(f"/api/admin/users/{admin_me['id']}/role", json={"is_admin": False}).status_code == 400
    assert admin.put(f"/api/admin/users/{admin_me['id']}/status", json={"is_active": False}).status_code == 400
    assert admin.delete(f"/api/admin/users/{admin_me['id']}").status_code == 400

    # 3) 防呆保护：不能降权/停用/删除 local 账号
    local_id: int | None = None
    with db_session() as conn:
        with conn:
            cur = conn.execute(
                "INSERT INTO users (username, password_hash, is_admin, is_active, created_at) VALUES (?, ?, 1, 1, ?)",
                (LOCAL_USERNAME, hash_password("LocalSecret123!"), now_local().isoformat()),
            )
            local_id = int(cur.lastrowid)
    try:
        assert admin.put(f"/api/admin/users/{local_id}/role", json={"is_admin": False}).status_code == 400
        assert admin.put(f"/api/admin/users/{local_id}/status", json={"is_active": False}).status_code == 400
        assert admin.delete(f"/api/admin/users/{local_id}").status_code == 400
    finally:
        with db_session() as conn:
            with conn:
                conn.execute("DELETE FROM users WHERE id = ?", (local_id,))

    # 4) 角色切换：普通用户 -> 管理员 -> 普通用户
    u_cli = type(client)(client.app)
    assert u_cli.post("/api/auth/login", json={"username": "u-lifecycle", "password": "UserPass123!"}).status_code == 200
    assert u_cli.get("/api/admin/users").status_code == 403

    r_promote = admin.put(f"/api/admin/users/{u_life['id']}/role", json={"is_admin": True})
    assert r_promote.status_code == 200 and r_promote.json()["is_admin"] is True
    assert u_cli.get("/api/admin/users").status_code == 200

    # 降回普通用户
    r_demote = admin.put(f"/api/admin/users/{u_life['id']}/role", json={"is_admin": False})
    assert r_demote.status_code == 200 and r_demote.json()["is_admin"] is False
    assert u_cli.get("/api/admin/users").status_code == 403

    # 5) 停用账号：立即踢出在线会话（401）并阻止登录（403）
    r_disable = admin.put(f"/api/admin/users/{u_life['id']}/status", json={"is_active": False})
    assert r_disable.status_code == 200 and r_disable.json()["is_active"] is False
    assert u_cli.get("/api/auth/me").status_code == 401

    login_blocked = type(client)(client.app).post(
        "/api/auth/login", json={"username": "u-lifecycle", "password": "UserPass123!"}
    )
    assert login_blocked.status_code == 403
    assert "停用" in login_blocked.json()["detail"]

    # 重新启用后恢复正常登录
    r_enable = admin.put(f"/api/admin/users/{u_life['id']}/status", json={"is_active": True})
    assert r_enable.status_code == 200 and r_enable.json()["is_active"] is True
    assert u_cli.post("/api/auth/login", json={"username": "u-lifecycle", "password": "UserPass123!"}).status_code == 200

    # 6) 给 u-with-job 写入一条任务：用户列表 job_count 反映为 1，且删除该用户返回 409
    job_id = "20260725-user-del-409"
    ts = now_local().isoformat()
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    created_at, finished_at, generated_files, report_date, selected_systems
                ) VALUES (?, ?, 'completed', 100, '完成', '', ?, ?, ?, '[]', '2026-07-25', '["TOC"]')
                """,
                (job_id, u_job["id"], str(config.report_dir / job_id), ts, ts),
            )
    users_after_job = {u["username"]: u for u in admin.get("/api/admin/users").json()}
    assert users_after_job["u-with-job"]["job_count"] == 1

    del_conflict = admin.delete(f"/api/admin/users/{u_job['id']}")
    assert del_conflict.status_code == 409
    assert "停用账号" in del_conflict.json()["detail"]

    # 清理任务后允许安全删除
    assert admin.delete(f"/api/admin/jobs/{job_id}").status_code == 200
    assert admin.delete(f"/api/admin/users/{u_job['id']}").status_code == 200

    # 7) 无关联任务用户（含在线会话和审计记录）删除成功，会话清空且原审计日志保留
    r_del_life = admin.delete(f"/api/admin/users/{u_life['id']}")
    assert r_del_life.status_code == 200
    assert u_cli.get("/api/auth/me").status_code == 401
    remaining_names = {u["username"] for u in admin.get("/api/admin/users").json()}
    assert "u-lifecycle" not in remaining_names
    assert "u-with-job" not in remaining_names

    # 8) 审计动作枚举包含全部 8 个新增动作
    actions = set(admin.get("/api/admin/audits").json()["actions"])
    assert {
        "smtp_config_updated",
        "smtp_config_reset",
        "smtp_test_sent",
        "system_recipients_updated",
        "system_recipients_reset",
        "user_role_updated",
        "user_status_updated",
        "user_deleted",
    }.issubset(actions)


def test_database_migration_backward_compatible_with_legacy_users_table(tmp_path):
    """旧库缺少 users.is_active 与新配置表时，initialize 演进无损且旧用户默认启用。"""
    import sqlite3

    from backend.db import SCHEMA, _add_missing_columns

    legacy_db = tmp_path / "legacy_app.db"
    with sqlite3.connect(legacy_db) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute(
            """
            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                is_admin INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                last_login_at TEXT
            )
            """
        )
        conn.execute(
            "INSERT INTO users (username, password_hash, is_admin, created_at) VALUES ('old-admin', 'hash', 1, '2026-01-01')"
        )
        conn.executescript(SCHEMA)
        _add_missing_columns(conn)

        # 旧用户自动获得 is_active=1
        row = conn.execute("SELECT username, is_active FROM users WHERE username = 'old-admin'").fetchone()
        assert row["is_active"] == 1

        # 模拟旧镜像 85c2f25 回退写入（不显式指定 is_active 列）仍可正常插入
        conn.execute(
            "INSERT INTO users (username, password_hash, is_admin, created_at) VALUES ('rollback-user', 'hash', 0, '2026-01-02')"
        )
        row2 = conn.execute("SELECT username, is_active FROM users WHERE username = 'rollback-user'").fetchone()
        assert row2["is_active"] == 1

        # 新表已存在
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        assert {"app_settings", "system_recipient_overrides"}.issubset(tables)


def test_tob_friday_job_email_suggestions_and_mail_subject(admin):
    """周五 TOB 任务端到端验证：自动生成日+周两份 DOCX，共享 TOB 白名单且邮件主题正确。"""
    import time
    from backend.jobs import require_locked_report
    from backend.mail import build_email_body, build_email_subject, suggested_recipients_for_file
    from core.report_service import GenerationSummary

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "2026-09-04/TOB/TOB_CDFW101BHW-10.241.119.110_20260904_110000.log",
            "<CDFW101BHW>display version\nHuawei VRP\n",
        )
    r_up = admin.post(
        "/api/uploads",
        files=[("files", ("tob-fri.zip", buf.getvalue(), "application/zip"))],
    )
    assert r_up.status_code == 200, r_up.text
    upload_id = r_up.json()["upload_id"]

    r_job = admin.post(
        "/api/jobs",
        json={"upload_id": upload_id, "systems": ["TOB"], "report_date": "2026-09-04"},
    )
    assert r_job.status_code == 200, r_job.text
    job_id = r_job.json()["job_id"]

    detail = None
    for _ in range(80):
        detail = admin.get(f"/api/jobs/{job_id}").json()
        if detail["status"] in ("completed", "failed"):
            break
        time.sleep(0.05)

    assert detail is not None and detail["status"] == "completed", detail
    file_names = [f["name"] for f in detail["generated_files"]]
    assert file_names == [
        "TOB2026-09-04日巡检报告.docx",
        "TOB2026-8.31-9.4周巡检报告.docx",
    ]

    r_sug = admin.get(f"/api/jobs/{job_id}/email-suggestions")
    assert r_sug.status_code == 200
    by_name = {item["name"]: item["recipients"] for item in r_sug.json()["suggestions"]}
    assert by_name["TOB2026-8.31-9.4周巡检报告.docx"] == by_name["TOB2026-09-04日巡检报告.docx"]
    assert by_name["TOB2026-8.31-9.4周巡检报告.docx"] == suggested_recipients_for_file(
        "TOB2026-09-04日巡检报告.docx"
    )
    assert len(by_name["TOB2026-8.31-9.4周巡检报告.docx"]) > 0

    assert build_email_subject(["TOB2026-8.31-9.4周巡检报告.docx"]) == "2026-09-04 TOB周巡检报告"
    assert build_email_subject(["TOB2026-09-04日巡检报告.docx"]) == "2026-09-04 TOB巡检报告"
    assert (
        build_email_body(["TOB2026-09-04日巡检报告.docx"], report_date="2026-09-04")
        == "尊敬的领导，9月4日设备巡检结果无异常，见附件"
    )

    # 动态锁定版本在周五生成 2 份 TOB 报告时应通过校验
    summary = GenerationSummary(
        target_date="2026-09-04",
        log_root="/tmp/logs",
        output_dir="/tmp/out",
        generated_files=file_names,
        audit_lines=[],
    )
    require_locked_report(summary, {"display_name": "TOB网络设备"}, expected_count=2)


def test_spa_static_files_no_cache_and_asset_404(tmp_path):
    """验证 SPAStaticFiles 对 HTML 入口强制禁缓存，且缺失静态资源返回 404 而非 HTML。"""
    from starlette.applications import Starlette
    from starlette.routing import Mount
    from starlette.testclient import TestClient

    from backend.static_files import SPAStaticFiles

    dist_dir = tmp_path / "dist"
    assets_dir = dist_dir / "assets"
    assets_dir.mkdir(parents=True)
    (dist_dir / "index.html").write_text("<html><body>spa</body></html>", encoding="utf-8")
    (assets_dir / "app.js").write_text("console.log('ok');", encoding="utf-8")

    spa_app = Starlette(
        routes=[Mount("/app", app=SPAStaticFiles(directory=str(dist_dir), html=True))]
    )
    with TestClient(spa_app) as test_client:
        r_admin = test_client.get("/app/admin")
        assert r_admin.status_code == 200
        assert "text/html" in r_admin.headers.get("content-type", "")
        assert "no-store" in r_admin.headers.get("cache-control", "")

        r_head = test_client.head("/app/admin")
        assert r_head.status_code == 200
        assert "no-store" in r_head.headers.get("cache-control", "")

        r_root = test_client.get("/app/")
        assert r_root.status_code == 200
        assert "no-store" in r_root.headers.get("cache-control", "")

        r_asset_ok = test_client.get("/app/assets/app.js")
        assert r_asset_ok.status_code == 200

        r_asset_missing = test_client.get("/app/assets/missing-chunk.js")
        assert r_asset_missing.status_code == 404


def test_email_grouping_subject_and_body_policy(admin, app_module, monkeypatch):
    """验证邮件分组（仅网管 1/2/3 合并）、标题与正文新规及防重复附件。"""
    import json as _json

    import backend.routes.email as email_route
    from backend.config import config, now_local
    from backend.db import db_session
    from backend.mail import build_email_body, build_email_subject, email_group_key

    admin_me = admin.get("/api/auth/me").json()
    job_id = "20260904-mail-policy-1"
    out_dir = config.report_dir / job_id
    out_dir.mkdir(parents=True, exist_ok=True)
    report_names = [
        "TOC2026-09-04日巡检报告.docx",
        "GPRS系统网络设备2026-09-04日巡检报告.docx",
        "网管1系统网络设备2026-09-04日巡检报告.docx",
        "网管2系统网络设备2026-09-04日巡检报告.docx",
        "网管3系统网络设备2026-09-04日巡检报告.docx",
        "TOB2026-09-04日巡检报告.docx",
        "TOB2026-8.31-9.4周巡检报告.docx",
        "短信系统网络设备2026-09-04日巡检报告.docx",
        "智能网络设备2026-09-04日巡检报告.docx",
    ]
    report_paths = []
    for name in report_names:
        file_path = out_dir / name
        file_path.write_bytes(b"PK\x03\x04mail-policy-test")
        report_paths.append(str(file_path))

    ts = now_local().isoformat()
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    created_at, finished_at, generated_files, report_date, selected_systems
                ) VALUES (?, ?, 'completed', 100, '完成', '', ?, ?, ?, ?, '2026-09-04', ?)
                """,
                (
                    job_id,
                    admin_me["id"],
                    str(out_dir),
                    ts,
                    ts,
                    _json.dumps(report_paths, ensure_ascii=False),
                    _json.dumps(
                        ["TOC", "GPRS", "NM1", "NM2", "NM3", "TOB", "SMS", "IntelligentNet"],
                        ensure_ascii=False,
                    ),
                ),
            )

    captured_messages: list[dict] = []

    def fake_send_emails(**kwargs):
        captured_messages.extend(kwargs["messages"])
        return [{"ok": True, "refused": [], "error": ""} for _ in kwargs["messages"]]

    monkeypatch.setattr(email_route, "SMTP_HOST", "smtp.policy.test")
    monkeypatch.setattr(email_route, "SMTP_USERNAME", "policy-sender@example.com")
    monkeypatch.setattr(email_route, "SMTP_PASSWORD", "policy-secret")
    monkeypatch.setattr(email_route, "send_emails", fake_send_emails)

    try:
        admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        suggestions = admin.get(f"/api/jobs/{job_id}/email-suggestions").json()["suggestions"]
        by_name = {item["name"]: item["recipients"] for item in suggestions}
        assert all(len(by_name[name]) > 0 for name in report_names)

        payload_files = [{"name": name, "recipients": by_name[name]} for name in report_names]
        # 重复提交同名 TOC 文件与同收件人，验证不重复成封且不重复附带附件
        payload_files.append({"name": "TOC2026-09-04日巡检报告.docx", "recipients": by_name["TOC2026-09-04日巡检报告.docx"]})

        r_send = admin.post(f"/api/jobs/{job_id}/send-email", json={"files": payload_files})
        assert r_send.status_code == 200, r_send.text
        assert r_send.json()["ok"] is True

        # 共 7 封邮件：网管 1/2/3 合并 1 封，其余 TOC/GPRS/TOB日报/TOB周报/短信/智能网各发 1 封
        assert len(captured_messages) == 7

        by_subject = {msg["subject"]: msg for msg in captured_messages}
        expected_subjects = {
            "2026-09-04 TOC巡检报告": 1,
            "2026-09-04 GPRS巡检报告": 1,
            "2026-09-04 网管巡检报告": 3,
            "2026-09-04 TOB巡检报告": 1,
            "2026-09-04 TOB周巡检报告": 1,
            "2026-09-04 短信巡检报告": 1,
            "2026-09-04 智能网巡检报告": 1,
        }
        assert set(by_subject.keys()) == set(expected_subjects.keys())
        for subject, att_count in expected_subjects.items():
            msg = by_subject[subject]
            assert len(msg["attachments"]) == att_count
            assert msg["body"] == "尊敬的领导，9月4日设备巡检结果无异常，见附件"

        netmgmt_msg = by_subject["2026-09-04 网管巡检报告"]
        assert [name for name, _ in netmgmt_msg["attachments"]] == [
            "网管1系统网络设备2026-09-04日巡检报告.docx",
            "网管2系统网络设备2026-09-04日巡检报告.docx",
            "网管3系统网络设备2026-09-04日巡检报告.docx",
        ]

        # 补充各类文件名、跨年周巡检、网管单发、自定义系统及分组键边界断言
        assert build_email_subject(["软交换网络设备2026-12-04日巡检报告.docx"]) == "2026-12-04 软交换巡检报告"
        assert (
            build_email_subject(["西藏移动5GToB（华为） 交换机设备月巡检报告2026-12-04.docx"])
            == "2026-12-04 西藏5GToB月巡检报告"
        )
        assert build_email_subject(["TOB2025.12.29-2026.1.2周巡检报告.docx"]) == "2026-01-02 TOB周巡检报告"
        assert (
            build_email_body(["TOB2025.12.29-2026.1.2周巡检报告.docx"])
            == "尊敬的领导，1月2日设备巡检结果无异常，见附件"
        )
        assert build_email_subject(["网管2系统网络设备2026-12-04日巡检报告.docx"]) == "2026-12-04 网管巡检报告"
        assert build_email_subject(["核心网关2026-12-04日巡检报告.docx"]) == "2026-12-04 核心网关巡检报告"

        assert email_group_key(
            "网管1系统网络设备2026-12-04日巡检报告.docx", ["a@x.com"]
        ) != email_group_key(
            "网管2系统网络设备2026-12-04日巡检报告.docx", ["b@x.com"]
        )
        assert email_group_key(
            "网管1系统网络设备2026-12-04日巡检报告.docx", ["a@x.com", "b@x.com"]
        ) == email_group_key(
            "网管2系统网络设备2026-12-04日巡检报告.docx", ["b@x.com", "a@x.com"]
        )
    finally:
        admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        admin.delete(f"/api/admin/jobs/{job_id}")


def test_preview_email_endpoint_and_security(admin, plain_user, app_module):
    """验证 /preview-email 在未配置 SMTP 时仍可预览准确分组/标题/正文，且严守安全边界。"""
    import json as _json

    from backend.config import config, now_local
    from backend.db import db_session

    admin_me = admin.get("/api/auth/me").json()
    job_id = "20260904-mail-preview-1"
    out_dir = config.report_dir / job_id
    out_dir.mkdir(parents=True, exist_ok=True)
    report_names = [
        "TOC2026-09-04日巡检报告.docx",
        "GPRS系统网络设备2026-09-04日巡检报告.docx",
        "网管1系统网络设备2026-09-04日巡检报告.docx",
        "网管2系统网络设备2026-09-04日巡检报告.docx",
        "网管3系统网络设备2026-09-04日巡检报告.docx",
        "TOB2026-09-04日巡检报告.docx",
        "TOB2026-8.31-9.4周巡检报告.docx",
    ]
    report_paths = []
    for name in report_names:
        file_path = out_dir / name
        file_path.write_bytes(b"PK\x03\x04mail-preview-test")
        report_paths.append(str(file_path))

    ts = now_local().isoformat()
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    created_at, finished_at, generated_files, report_date, selected_systems
                ) VALUES (?, ?, 'completed', 100, '完成', '', ?, ?, ?, ?, '2026-09-04', ?)
                """,
                (
                    job_id,
                    admin_me["id"],
                    str(out_dir),
                    ts,
                    ts,
                    _json.dumps(report_paths, ensure_ascii=False),
                    _json.dumps(["TOC", "GPRS", "NM1", "NM2", "NM3", "TOB"], ensure_ascii=False),
                ),
            )

    try:
        admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        suggestions = admin.get(f"/api/jobs/{job_id}/email-suggestions").json()["suggestions"]
        by_name = {item["name"]: item["recipients"] for item in suggestions}
        payload_files = [{"name": name, "recipients": by_name[name]} for name in report_names]

        r_preview = admin.post(f"/api/jobs/{job_id}/preview-email", json={"files": payload_files})
        assert r_preview.status_code == 200, r_preview.text
        data = r_preview.json()
        assert "password" not in data
        assert data["smtp_configured"] is False
        assert data["total_emails"] == 5
        assert data["total_attachments"] == 7
        assert data["missing_files"] == []

        by_subject = {item["subject"]: item for item in data["emails"]}
        expected_subjects = {
            "2026-09-04 TOC巡检报告": (1, False),
            "2026-09-04 GPRS巡检报告": (1, False),
            "2026-09-04 网管巡检报告": (3, True),
            "2026-09-04 TOB巡检报告": (1, False),
            "2026-09-04 TOB周巡检报告": (1, False),
        }
        assert set(by_subject.keys()) == set(expected_subjects.keys())
        for subject, (att_count, merged) in expected_subjects.items():
            mail_item = by_subject[subject]
            assert len(mail_item["attachments"]) == att_count
            assert mail_item["merged"] is merged
            assert mail_item["body"] == "尊敬的领导，9月4日设备巡检结果无异常，见附件"

        # 外部非白名单收件人必须返回 403
        r_forbidden_rcpt = admin.post(
            f"/api/jobs/{job_id}/preview-email",
            json={"files": [{"name": "TOC2026-09-04日巡检报告.docx", "recipients": ["evil@outside.com"]}]},
        )
        assert r_forbidden_rcpt.status_code == 403

        # 路径穿越文件名必须被拒绝
        r_traversal = admin.post(
            f"/api/jobs/{job_id}/preview-email",
            json={"files": [{"name": "../../runtime/app.db", "recipients": by_name["TOC2026-09-04日巡检报告.docx"]}]},
        )
        assert r_traversal.status_code == 400

        # 非任务归属普通用户越权预览必须返回 403
        r_other_user = plain_user.post(
            f"/api/jobs/{job_id}/preview-email",
            json={"files": [{"name": "TOC2026-09-04日巡检报告.docx", "recipients": by_name["TOC2026-09-04日巡检报告.docx"]}]},
        )
        assert r_other_user.status_code == 403
    finally:
        admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        admin.delete(f"/api/admin/jobs/{job_id}")


def test_global_cc_settings_preview_and_forced_delivery(admin, plain_user, app_module, monkeypatch):
    """验证全局统一固定抄送人：管理员可配置、SMTP 重置解耦、普通用户不可篡改且真实 SMTP 抄送生效。"""
    import email as std_email
    import json as _json

    import backend.email_service as email_service
    import backend.routes.email as email_route
    from backend.config import config, now_local
    from backend.db import db_session

    plain_me = plain_user.get("/api/auth/me").json()
    job_id = "20260904-global-cc-1"
    out_dir = config.report_dir / job_id
    out_dir.mkdir(parents=True, exist_ok=True)
    toc_doc = out_dir / "TOC2026-09-04日巡检报告.docx"
    toc_doc.write_bytes(b"PK\x03\x04toc-global-cc-test")
    ts = now_local().isoformat()
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    created_at, finished_at, generated_files, report_date, selected_systems
                ) VALUES (?, ?, 'completed', 100, '完成', '', ?, ?, ?, ?, '2026-09-04', '["TOC"]')
                """,
                (
                    job_id,
                    plain_me["id"],
                    str(out_dir),
                    ts,
                    ts,
                    _json.dumps([str(toc_doc)], ensure_ascii=False),
                ),
            )

    try:
        # 1) 非法请求校验：非数组 / 非法邮箱均返回 400
        assert admin.put("/api/admin/email-settings/cc", json={"cc_recipients": "bad"}).status_code == 400
        assert (
            admin.put("/api/admin/email-settings/cc", json={"cc_recipients": ["not-an-email"]}).status_code
            == 400
        )

        # 获取 TOC 默认第一主送人用于测试主送与抄送重叠去重
        sugg_init = plain_user.get(f"/api/jobs/{job_id}/email-suggestions")
        assert sugg_init.status_code == 200
        toc_first_recipient = sugg_init.json()["suggestions"][0]["recipients"][0]

        # 2) 管理员保存全局抄送人（包含重复大小写邮箱 + 与 TOC 主送人重叠地址 + 独立抄送地址）
        r_save_cc = admin.put(
            "/api/admin/email-settings/cc",
            json={
                "cc_recipients": [
                    toc_first_recipient,
                    "leader-cc@xz.chinamobile.com",
                    "LEADER-CC@xz.chinamobile.com",
                ]
            },
        )
        assert r_save_cc.status_code == 200, r_save_cc.text
        saved_cc = r_save_cc.json()
        assert saved_cc["ok"] is True
        assert saved_cc["cc_recipients"] == [toc_first_recipient, "leader-cc@xz.chinamobile.com"]

        # GET /api/admin/email-settings 返回 cc_recipients
        email_cfg = admin.get("/api/admin/email-settings").json()
        assert email_cfg["cc_recipients"] == [toc_first_recipient, "leader-cc@xz.chinamobile.com"]

        # 3) 重置 SMTP 配置绝不应清除全局抄送人
        r_reset_smtp = admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        assert r_reset_smtp.status_code == 200
        assert r_reset_smtp.json()["cc_recipients"] == [toc_first_recipient, "leader-cc@xz.chinamobile.com"]

        # 4) 普通用户 email-suggestions 与 preview-email 均可看到固定抄送，且单封抄送已去重主送人
        r_sugg = plain_user.get(f"/api/jobs/{job_id}/email-suggestions")
        assert r_sugg.status_code == 200
        assert r_sugg.json()["cc_recipients"] == [toc_first_recipient, "leader-cc@xz.chinamobile.com"]

        r_prev = plain_user.post(
            f"/api/jobs/{job_id}/preview-email",
            json={"files": [{"name": toc_doc.name, "recipients": [toc_first_recipient]}]},
        )
        assert r_prev.status_code == 200, r_prev.text
        prev_data = r_prev.json()
        assert prev_data["cc_recipients"] == [toc_first_recipient, "leader-cc@xz.chinamobile.com"]
        assert prev_data["emails"][0]["to_addrs"] == [toc_first_recipient]
        assert prev_data["emails"][0]["cc_addrs"] == ["leader-cc@xz.chinamobile.com"]

        # 5) 拦截底层 smtplib.SMTP_SSL 验证真实 send_emails 构造了 Cc 头和全量信封收件人
        smtp_calls: list[dict] = []

        class FakeSMTPSSL:
            def __init__(self, host, port, context=None, timeout=None):
                self.record = {"host": host, "port": port, "sent": []}
                smtp_calls.append(self.record)

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

            def login(self, username, password):
                self.record["username"] = username
                self.record["password"] = password

            def sendmail(self, from_addr, to_addrs, raw_msg):
                self.record["sent"].append((from_addr, list(to_addrs), raw_msg))
                return {}

        monkeypatch.setattr(email_service.smtplib, "SMTP_SSL", FakeSMTPSSL)
        monkeypatch.setattr(email_route, "SMTP_HOST", "smtp.cc.test")
        monkeypatch.setattr(email_route, "SMTP_USERNAME", "cc-sender@example.com")
        monkeypatch.setattr(email_route, "SMTP_PASSWORD", "cc-secret")

        # 普通用户请求里即使故意传入虚假 cc/cc_recipients 试图覆盖，后端也必须忽略并强制用全局配置
        r_send = plain_user.post(
            f"/api/jobs/{job_id}/send-email",
            json={
                "cc": [],
                "cc_recipients": ["evil@outside.com"],
                "files": [
                    {
                        "name": toc_doc.name,
                        "recipients": [toc_first_recipient],
                        "cc": [],
                    }
                ],
            },
        )
        assert r_send.status_code == 200, r_send.text
        send_res = r_send.json()
        assert send_res["sent"][0]["cc"] == ["leader-cc@xz.chinamobile.com"]

        assert len(smtp_calls) == 1
        assert len(smtp_calls[0]["sent"]) == 1
        _, envelope_addrs, raw_msg = smtp_calls[0]["sent"][0]
        assert envelope_addrs == [toc_first_recipient, "leader-cc@xz.chinamobile.com"]
        parsed_msg = std_email.message_from_string(raw_msg)
        assert parsed_msg["Cc"] == "leader-cc@xz.chinamobile.com"
        assert "evil@outside.com" not in raw_msg
    finally:
        admin.put("/api/admin/email-settings/cc", json={"cc_recipients": []})
        admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        admin.delete(f"/api/admin/jobs/{job_id}")


def test_admin_email_body_template_customization_and_delivery(admin, plain_user, app_module, monkeypatch):
    """验证管理员可在后台在线编辑/恢复邮件正文模板，且预览与真实发信即刻生效。"""
    import json as _json

    import backend.routes.email as email_route
    from backend.config import config, now_local
    from backend.db import db_session

    plain_me = plain_user.get("/api/auth/me").json()
    job_id = "20260904-email-body-tpl-1"
    out_dir = config.report_dir / job_id
    out_dir.mkdir(parents=True, exist_ok=True)
    toc_doc = out_dir / "TOC2026-09-04日巡检报告.docx"
    toc_doc.write_bytes(b"PK\x03\x04toc-body-tpl-test")
    ts = now_local().isoformat()
    with db_session() as conn:
        with conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, user_id, status, progress, status_detail, input_path, output_path,
                    created_at, finished_at, generated_files, report_date, selected_systems
                ) VALUES (?, ?, 'completed', 100, '完成', '', ?, ?, ?, ?, '2026-09-04', '["TOC"]')
                """,
                (
                    job_id,
                    plain_me["id"],
                    str(out_dir),
                    ts,
                    ts,
                    _json.dumps([str(toc_doc)], ensure_ascii=False),
                ),
            )

    try:
        # 1) 参数校验：空内容、纯空白、超长、非文本均返回 400
        assert admin.put("/api/admin/email-settings/body", json={"body_template": ""}).status_code == 400
        assert admin.put("/api/admin/email-settings/body", json={"body_template": "   \n  "}).status_code == 400
        assert admin.put("/api/admin/email-settings/body", json={"body_template": "a" * 2001}).status_code == 400
        assert admin.put("/api/admin/email-settings/body", json={"body_template": 123}).status_code == 400

        # 2) 管理员保存自定义多行模板（含日期变量与未定义花括号，验证渲染安全不报错）
        custom_tpl = "尊敬的各位领导：\n{M}月{D}日（{YYYY-MM-DD}）巡检完成，状态正常，详见附件。{未定义标记}"
        r_save = admin.put("/api/admin/email-settings/body", json={"body_template": custom_tpl})
        assert r_save.status_code == 200, r_save.text
        saved = r_save.json()
        assert saved["ok"] is True
        assert saved["body_template"] == custom_tpl
        assert saved["body_template_customized"] is True

        # GET /api/admin/email-settings 同步带出自定义模板
        cfg = admin.get("/api/admin/email-settings").json()
        assert cfg["body_template"] == custom_tpl
        assert cfg["body_template_customized"] is True

        # 3) 重置 SMTP 配置不清除正文模板
        r_reset_smtp = admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        assert r_reset_smtp.status_code == 200
        assert r_reset_smtp.json()["body_template"] == custom_tpl
        assert r_reset_smtp.json()["body_template_customized"] is True

        # 4) 预览与实际发信均即刻按自定义模板渲染报告归档日期
        sugg = plain_user.get(f"/api/jobs/{job_id}/email-suggestions").json()["suggestions"]
        toc_rcpt = sugg[0]["recipients"][0]
        expected_rendered = "尊敬的各位领导：\n9月4日（2026-09-04）巡检完成，状态正常，详见附件。{未定义标记}"

        r_prev = plain_user.post(
            f"/api/jobs/{job_id}/preview-email",
            json={"files": [{"name": toc_doc.name, "recipients": [toc_rcpt]}]},
        )
        assert r_prev.status_code == 200, r_prev.text
        assert r_prev.json()["emails"][0]["body"] == expected_rendered

        captured: list[dict] = []

        def fake_send_emails(**kwargs):
            captured.extend(kwargs["messages"])
            return [{"ok": True, "refused": [], "error": ""} for _ in kwargs["messages"]]

        monkeypatch.setattr(email_route, "SMTP_HOST", "smtp.body.test")
        monkeypatch.setattr(email_route, "SMTP_USERNAME", "body-sender@example.com")
        monkeypatch.setattr(email_route, "SMTP_PASSWORD", "body-secret")
        monkeypatch.setattr(email_route, "send_emails", fake_send_emails)

        r_send = plain_user.post(
            f"/api/jobs/{job_id}/send-email",
            json={"files": [{"name": toc_doc.name, "recipients": [toc_rcpt]}]},
        )
        assert r_send.status_code == 200, r_send.text
        assert len(captured) == 1
        assert captured[0]["body"] == expected_rendered

        # 5) 恢复默认正文模板后即刻回落默认文案
        r_reset_body = admin.put("/api/admin/email-settings/body", json={"reset": True})
        assert r_reset_body.status_code == 200, r_reset_body.text
        assert r_reset_body.json()["body_template_customized"] is False

        r_prev_default = plain_user.post(
            f"/api/jobs/{job_id}/preview-email",
            json={"files": [{"name": toc_doc.name, "recipients": [toc_rcpt]}]},
        )
        assert r_prev_default.status_code == 200
        assert r_prev_default.json()["emails"][0]["body"] == "尊敬的领导，9月4日设备巡检结果无异常，见附件"
    finally:
        admin.put("/api/admin/email-settings/body", json={"reset": True})
        admin.put("/api/admin/email-settings", json={"reset_to_env": True})
        admin.delete(f"/api/admin/jobs/{job_id}")






