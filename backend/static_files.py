"""前端静态文件托管。

线上仍由 Nginx 直发 /app/，容器里不带 dist 时这里自动跳过挂载；
本地把 dist 放进来，一条 python server.py 就能用，不必装 Nginx 或 Node。
"""

from __future__ import annotations

import inspect
import logging
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import FileResponse
from starlette.staticfiles import StaticFiles

from backend.config import config

logger = logging.getLogger(__name__)

MOUNT_PATH = "/app"
_FILE_RESPONSE_ACCEPTS_METHOD = "method" in inspect.signature(FileResponse.__init__).parameters
NO_CACHE_HEADERS = {
    "Cache-Control": "no-cache, no-store, must-revalidate",
    "Pragma": "no-cache",
    "Expires": "0",
}
_STATIC_ASSET_SUFFIXES = frozenset(
    {
        ".js",
        ".mjs",
        ".css",
        ".map",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".svg",
        ".ico",
        ".woff",
        ".woff2",
        ".ttf",
        ".json",
        ".txt",
        ".wasm",
    }
)


def _is_static_asset_path(path: str) -> bool:
    normalized = path.lstrip("/").split("?", 1)[0]
    if not normalized:
        return False
    if normalized.startswith("assets/"):
        return True
    return Path(normalized).suffix.lower() in _STATIC_ASSET_SUFFIXES


class SPAStaticFiles(StaticFiles):
    """带 history fallback 的静态文件。

    StaticFiles(html=True) 只会去找 404.html，找不到就抛 404 ——
    刷新 /app/tasks/20260727-001 这种深链会直接白屏。Nginx 那边靠
    try_files ... /app/index.html 兜住，这里要自己补上。
    同时对缺失的 assets/* 或静态资源直接返回 404，避免误返 HTML 破坏懒加载 chunk；
    对入口 index.html 强制禁用缓存，确保新版发布后浏览器立即加载新脚本清单。
    """

    def _index_response(self, scope) -> FileResponse:
        index_path = Path(str(self.directory)) / "index.html"
        kwargs: dict[str, Any] = {
            "path": index_path,
            "headers": NO_CACHE_HEADERS,
            "media_type": "text/html",
        }
        if _FILE_RESPONSE_ACCEPTS_METHOD:
            kwargs["method"] = scope.get("method", "GET")
        return FileResponse(**kwargs)

    async def get_response(self, path: str, scope):
        normalized = path.strip("/")
        if normalized in {"", ".", "index.html"} and scope.get("method", "GET") in ("GET", "HEAD"):
            index_path = Path(str(self.directory)) / "index.html"
            if index_path.is_file():
                return self._index_response(scope)
        try:
            response = await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code == 404 and not _is_static_asset_path(path):
                return self._index_response(scope)
            raise
        if normalized in {"", ".", "index.html"} or response.media_type == "text/html":
            for key, value in NO_CACHE_HEADERS.items():
                response.headers[key] = value
        return response


def mount_frontend(app: FastAPI) -> bool:
    """挂载前端。必须在所有 /api 路由注册之后调用。"""
    directory = config.frontend_dir
    if not (directory / "index.html").is_file():
        logger.info("未找到前端产物 %s，跳过静态托管（线上由 Nginx 直发）", directory)
        return False
    app.mount(MOUNT_PATH, SPAStaticFiles(directory=str(directory), html=True), name="frontend")
    logger.info("已托管前端 %s -> %s", directory, MOUNT_PATH)
    return True
