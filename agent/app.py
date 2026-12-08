"""ITYW AI 助手 agent 服务（LangGraph）。

定位：平台自研助手的后端大脑。工具能力全部来自 ITYW 平台自己的 MCP 端点
（server :8787/mcp，Streamable HTTP，零改动复用），本服务只负责：
  - 把 MCP 工具转成 LangChain tools（langchain-mcp-adapters）
  - LangGraph agent 循环 + SQLite checkpoint 会话记忆（thread_id）
  - 对平台后端暴露 SSE 流式接口：POST /chat {thread_id, message}
红线（与平台一致）：
  - 不伪造数据：一切事实来自工具结果；工具没返回就如实说没有
  - 凭据（资产账号密码）不查询、不外泄——MCP 工具层设计上也不提供
环境变量：
  AGENT_PORT=8791  AGENT_HOST=127.0.0.1
  ITYW_MCP_URL=http://127.0.0.1:8787/mcp   ITYW_MCP_TOKEN=（可选 Bearer）
  LLM_BASE_URL=https://...  LLM_API_KEY=...  LLM_MODEL=qwen2.5:32b
  AGENT_DB=data/checkpoints.db
  界面「AI 助手 → 模型配置」保存的设置存 data/llm_settings.json，优先于 .env，改后免重启。
"""
import asyncio
import json
import os
import time
from datetime import datetime
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

HERE = Path(__file__).resolve().parent
MCP_URL = os.environ.get("ITYW_MCP_URL", "http://127.0.0.1:8787/mcp")
MCP_TOKEN = os.environ.get("ITYW_MCP_TOKEN", "")
LLM_BASE_URL = os.environ.get("LLM_BASE_URL", "")
LLM_API_KEY = os.environ.get("LLM_API_KEY", "unused")
LLM_MODEL = os.environ.get("LLM_MODEL", "")
DB_PATH = Path(os.environ.get("AGENT_DB", str(HERE / "data" / "checkpoints.db")))
# 界面可配置的模型设置（覆盖 .env 种子）；放在 data/ 下：compose 已卷挂载、gitignore 已排除
SETTINGS_PATH = Path(os.environ.get("AGENT_LLM_SETTINGS", str(DB_PATH.parent / "llm_settings.json")))

TOOLS_TTL = 300  # 秒；MCP 工具列表缓存，平台重启后最迟 5 分钟自动接上

SYS_PROMPT = """你是 ITYW IT 运维管理平台的内置运维助手。
你能使用的工具来自平台实时数据（Zabbix 监控、zCloud 数据库台账、资产台账、配置备份）。

规则（必须遵守）：
1. 一切事实必须来自工具返回的结果。工具没有返回数据时，如实说明"查询无结果"，绝不编造数字、设备、告警或时间。
2. 资产账号密码属于加密凭据，工具层不会提供，你也绝不向用户索要或展示密码。
3. 回答使用简体中文，简洁直接；多台设备/多条告警优先用 Markdown 表格列出。
4. 时间戳（毫秒）转换为"YYYY-MM-DD HH:mm"本地时间展示。
5. 用户说"最近"通常指近 24 小时；"严重告警"用 monitor_summary / query_events 查当前活动告警。
6. 需要执行备份（backup_device_now）这类写操作前，先向用户复述目标设备名并等待用户明确同意。
7. 工具返回 isError 时，把错误如实转告并给出下一步建议（如"该设备未纳管/无备份记录"）。"""

app = FastAPI(title="ITYW Agent", docs_url=None, redoc_url=None)

# ---------- MCP 工具加载（带缓存） ----------
_tools: list = []
_tools_at: float = 0
_graph = None
_graph_tools_id: int = 0


# ---------- 模型配置：三层优先 界面保存(llm_settings.json) > .env > 空 ----------

def _env_cfg() -> dict:
    return {"base_url": LLM_BASE_URL, "api_key": LLM_API_KEY, "model": LLM_MODEL}


def _file_cfg() -> dict | None:
    try:
        with open(SETTINGS_PATH, encoding="utf-8") as f:
            d = json.load(f)
        return {k: str(d.get(k) or "") for k in ("base_url", "api_key", "model")}
    except Exception:
        return None


def llm_cfg() -> dict:
    env = _env_cfg()
    fc = _file_cfg()
    if fc and fc.get("model"):
        # 界面保存的 base_url/api_key 留空时回退 .env（密钥可以只改模型名）
        return {"base_url": fc["base_url"] or env["base_url"],
                "api_key": fc["api_key"] or env["api_key"],
                "model": fc["model"], "source": "settings"}
    return {**env, "source": "env"}


def mask_key(k: str) -> str:
    return (k[:4] + "…" + k[-4:]) if len(k) > 10 else ("…" if k else "")


def llm_ready() -> bool:
    return bool(llm_cfg()["model"])


def _no_proxy_clients(timeout: float):
    """httpx 同步/异步客户端，trust_env=False。

    开发机上进程常继承系统/沙箱的 HTTP_PROXY、HTTPS_PROXY（如 127.0.0.1:xxxx），
    httpx 默认 trust_env=True 会把对内网 LLM 网关的请求丢给该代理，
    被代理拒绝时表现为 openai.PermissionDeniedError: Error code 403。
    内网端点直连即可；确需走代理时设环境变量 LLM_USE_ENV_PROXY=1 恢复默认行为。
    """
    import httpx
    kw = {"timeout": timeout}
    if os.environ.get("LLM_USE_ENV_PROXY") != "1":
        kw["trust_env"] = False
    return httpx.Client(**kw), httpx.AsyncClient(**kw)


def llm(cfg: dict | None = None):
    c = cfg or llm_cfg()
    from langchain_openai import ChatOpenAI
    sc, ac = _no_proxy_clients(120)
    return ChatOpenAI(
        model=c["model"],
        api_key=c["api_key"] or "unused",
        base_url=c["base_url"] or None,
        temperature=0.2,
        streaming=True,
        timeout=120,
        http_client=sc,
        http_async_client=ac,
    )


async def get_tools():
    global _tools, _tools_at
    if _tools and time.time() - _tools_at < TOOLS_TTL:
        return _tools
    from langchain_mcp_adapters.client import MultiServerMCPClient
    conn = {"ityw": {"transport": "streamable_http", "url": MCP_URL}}
    if MCP_TOKEN:
        conn["ityw"]["headers"] = {"Authorization": f"Bearer {MCP_TOKEN}"}
    client = MultiServerMCPClient(conn)
    tools = await client.get_tools()
    if not tools:
        raise RuntimeError(f"MCP 端点未返回任何工具（{MCP_URL}）")
    _tools, _tools_at = tools, time.time()
    return _tools


def build_graph(model, tools, checkpointer):
    """langchain 1.x 的 create_agent 优先；旧版回退 create_react_agent。"""
    try:
        from langchain.agents import create_agent
        return create_agent(model=model, tools=tools, system_prompt=SYS_PROMPT, checkpointer=checkpointer)
    except ImportError:
        from langgraph.prebuilt import create_react_agent
        return create_react_agent(model, tools, prompt=SYS_PROMPT, checkpointer=checkpointer)


_saver = None
_saver_cm = None  # 必须保持模块级引用：局部变量会被 GC，导致下一请求 checkpointer 连接失效
_graph_cfg_sig = ""  # graph 使用的模型配置签名；界面改配置后签名不匹配 → 自动重建，无需重启


def _cfg_sig(c: dict) -> str:
    return f"{c['base_url']}|{c['model']}"


@app.get("/llm-settings")
async def llm_settings_get():
    c = llm_cfg()
    return {"ok": True, "base_url": c["base_url"], "model": c["model"],
            "api_key_masked": mask_key(c["api_key"]), "source": c["source"]}


@app.post("/llm-settings")
async def llm_settings_save(req: Request):
    """界面保存模型配置：写 llm_settings.json，下一条消息即生效（graph 按配置签名重建）。"""
    body = await req.json()
    model = str(body.get("model") or "").strip()
    base_url = str(body.get("base_url") or "").strip()
    if not model:
        return JSONResponse({"ok": False, "error": "model 不能为空"}, status_code=400)
    if base_url and not base_url.startswith(("http://", "https://")):
        return JSONResponse({"ok": False, "error": "base_url 需以 http(s):// 开头"}, status_code=400)
    # api_key：请求里留空 = 沿用已保存值（界面只回掩码，不回显明文）
    api_key = str(body.get("api_key") or "").strip() or _file_cfg_or_env_key()
    data = {"base_url": base_url, "api_key": api_key, "model": model,
            "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M")}
    try:
        SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
        with open(SETTINGS_PATH, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
    except Exception as e:
        return JSONResponse({"ok": False, "error": f"保存失败：{e}"}, status_code=500)
    return {"ok": True, "base_url": base_url, "model": model, "api_key_masked": mask_key(api_key)}


def _file_cfg_or_env_key() -> str:
    fc = _file_cfg()
    return (fc or {}).get("api_key") or LLM_API_KEY


@app.post("/llm-test")
async def llm_test(req: Request):
    """用将要生效的配置真实发一条最小补全——走与聊天相同的 OpenAI 兼容通道。"""
    body = await req.json()
    model = str(body.get("model") or "").strip()
    if not model:
        c = llm_cfg()
        base_url, api_key, model = c["base_url"], c["api_key"], c["model"]
    else:
        base_url = str(body.get("base_url") or "").strip() or llm_cfg()["base_url"]
        api_key = str(body.get("api_key") or "").strip() or _file_cfg_or_env_key()
    if not model:
        return {"ok": False, "error": "模型名为空：请填写 LiteLLM/Ollama 里注册的名（如 general）"}
    try:
        from openai import AsyncOpenAI
        timeout = 30
        sync_http, async_http = _no_proxy_clients(timeout)
        sync_http.close()
        async with async_http, AsyncOpenAI(
            base_url=base_url or "https://api.openai.com/v1",
            api_key=api_key or "unused",
            timeout=timeout,
            max_retries=0,
            http_client=async_http,
        ) as client:
            r = await asyncio.wait_for(
                client.chat.completions.create(
                    model=model, max_tokens=1,
                    messages=[{"role": "user", "content": "hi"}],
                ),
                timeout=timeout,
            )
        return {"ok": True, "model": model, "base_url": base_url,
                "reply_id": getattr(r, "id", "")[:24]}
    except TimeoutError:
        return {"ok": False, "error": "模型端点在 30 秒内未返回测试结果"}
    except Exception as e:
        return {"ok": False, "error": f"{type(e).__name__}: {str(e)[:300]}"}


@app.post("/chat")
async def chat(req: Request):
    body = await req.json()
    message = str(body.get("message") or "").strip()
    thread_id = str(body.get("thread_id") or "default")

    def sse(ev: dict) -> str:
        return "data: " + json.dumps(ev, ensure_ascii=False) + "\n\n"

    async def gen():
        global _graph, _graph_tools_id, _saver, _graph_cfg_sig
        if not message:
            yield sse({"type": "error", "message": "消息为空"})
            return
        if not llm_ready():
            yield sse({"type": "error", "message": "模型未配置：在本页「模型配置」填写 LiteLLM/Ollama 的模型名并保存，或 .env 设置 LLM_BASE_URL / LLM_MODEL"})
            return
        try:
            tools = await get_tools()
        except Exception as e:
            yield sse({"type": "error", "message": f"工具层连接失败：{e}（检查平台后端与 /mcp 是否在线）"})
            return
        cfg_llm = llm_cfg()
        if _graph is None or _graph_tools_id != id(_tools) or _graph_cfg_sig != _cfg_sig(cfg_llm):
            from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
            DB_PATH.parent.mkdir(parents=True, exist_ok=True)
            if _saver is None:
                global _saver_cm
                _saver_cm = AsyncSqliteSaver.from_conn_string(str(DB_PATH))
                _saver = await _saver_cm.__aenter__()
            _graph = build_graph(llm(cfg_llm), tools, _saver)
            _graph_tools_id = id(_tools)
            _graph_cfg_sig = _cfg_sig(cfg_llm)
        now = datetime.now().strftime("%Y-%m-%d %H:%M")
        # 注入当前时间，让"最近/今天"类问题有时间基准（不改动用户原文展示）
        user_msg = f"[当前时间 {now}]\n{message}"
        cfg = {"configurable": {"thread_id": thread_id}, "recursion_limit": 30}
        try:
            async for mode, chunk in _graph.astream(
                {"messages": [{"role": "user", "content": user_msg}]},
                config=cfg, stream_mode=["messages", "updates"],
            ):
                if mode == "messages":
                    msg, _meta = chunk
                    # 流式回复是 AIMessageChunk（type="AIMessageChunk"），不是 "ai"——别只判 "ai"
                    mtype = getattr(msg, "type", "")
                    if mtype in ("ai", "AIMessageChunk") and getattr(msg, "content", ""):
                        text = msg.content if isinstance(msg.content, str) else \
                            "".join(b.get("text", "") for b in msg.content if isinstance(b, dict))
                        if text:
                            yield sse({"type": "token", "text": text})
                elif mode == "updates":
                    for _node, update in (chunk or {}).items():
                        for msg in (update or {}).get("messages", []):
                            t = getattr(msg, "type", "")
                            if t == "ai" and getattr(msg, "tool_calls", None):
                                for tc in msg.tool_calls:
                                    yield sse({"type": "tool_start", "name": tc.get("name"),
                                               "args": tc.get("args") or {}})
                            elif t == "tool":
                                preview = str(getattr(msg, "content", ""))[:600]
                                yield sse({"type": "tool_done", "name": getattr(msg, "name", ""),
                                           "preview": preview,
                                           "isError": "error" in str(getattr(msg, "status", "")).lower()})
        except Exception as e:
            import traceback
            traceback.print_exc()
            yield sse({"type": "error", "message": f"agent 运行异常：{e}"})
        yield sse({"type": "done"})

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ---------- 告警 AI 诊断（非流式，供 server /api/ai/diagnose 调用） ----------
# 上下文由 server 从真实监控数据组装（告警+设备现值+同设备近期事件）。
# 红线：结论与依据只能来自上下文；信息不足如实说不足，绝不编造。

DIAG_SYS = """你是 ITYW IT 运维平台的告警诊断引擎。用户会给你一份告警上下文 JSON（来自真实监控数据）。
规则（必须遵守）：
1. 只依据上下文中的事实推理。上下文没有的设备、数字、时间一律不得出现；信息不足以判断根因时，在结论里如实说明"信息不足"并指出还需要什么数据。
2. 输出严格为一个 JSON 对象，不要输出任何其他文字、解释或 markdown 代码块：
{"conclusion":"一句话定性结论（≤60字，说清是什么问题、影响什么）","evidence":["依据1（引用上下文中的具体事实）","依据2"],"suggestion":["处理步骤1","处理步骤2"],"confidence":"高|中|低"}
3. evidence 每条必须对应上下文里真实存在的事实（告警消息、设备现值、时间、近期事件），不得虚构。
4. suggestion 给可执行的排查/处理步骤，按"先轻后重"排序；需要变更审批、重启设备、割接等高风险操作时必须单独标注"（需变更审批）"。
5. 上下文标注 noise（哨兵值，如传感器不可读 255）时，如实说明这是采集问题而非真实故障，避免误导处理。
6. status=resolved 表示该告警已恢复（历史告警）：结论定性当时发生了什么，suggestion 给复发观察与预防建议。
7. 全程使用简体中文。"""


def _parse_diag(text: str) -> dict | None:
    """稳健解析模型输出：直接 loads 失败时截取首个 {...} 再试；再失败返回 None。"""
    t = text.strip()
    if t.startswith("```"):
        t = t.strip("`").removeprefix("json").strip()
    try:
        d = json.loads(t)
    except Exception:
        s, e = t.find("{"), t.rfind("}")
        if s < 0 or e <= s:
            return None
        try:
            d = json.loads(t[s:e + 1])
        except Exception:
            return None
    if not isinstance(d, dict) or not str(d.get("conclusion") or "").strip():
        return None
    ev = d.get("evidence")
    sg = d.get("suggestion")
    return {
        "conclusion": str(d["conclusion"])[:300],
        "evidence": [str(x)[:200] for x in ev if str(x).strip()][:8] if isinstance(ev, list) else [],
        "suggestion": [str(x)[:200] for x in sg if str(x).strip()][:8] if isinstance(sg, list) else [],
        "confidence": d.get("confidence") if d.get("confidence") in ("高", "中", "低") else "中",
    }


@app.post("/diagnose")
async def diagnose(req: Request):
    body = await req.json()
    context = body.get("context")
    if not isinstance(context, dict):
        return JSONResponse({"ok": False, "error": "context 必须为对象"}, status_code=400)
    if not llm_ready():
        return JSONResponse({"ok": False, "error": "模型未配置：在「AI 助手 → 模型配置」保存后再试"}, status_code=503)
    c = llm_cfg()
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    user_msg = f"[当前时间 {now}]\n告警上下文 JSON：\n{json.dumps(context, ensure_ascii=False)}"
    try:
        # 诊断走单次补全（不进 agent 工具循环）：上下文已由 server 备齐，无需再查工具
        r = await llm(c).ainvoke([{"role": "system", "content": DIAG_SYS},
                                  {"role": "user", "content": user_msg}])
        text = r.content if isinstance(r.content, str) else \
            "".join(b.get("text", "") for b in r.content if isinstance(b, dict))
    except Exception as e:
        return JSONResponse({"ok": False, "error": f"{type(e).__name__}: {str(e)[:300]}"}, status_code=502)
    d = _parse_diag(text or "")
    if d is None:
        # 模型没按 JSON 输出：不猜内容，原文降级为结论展示（如实标注）
        return {"ok": True, "diagnosis": {"conclusion": (text or "").strip()[:500] or "模型未返回内容",
                                          "evidence": [], "suggestion": [], "confidence": "低"},
               "model": c["model"], "parse": "fallback"}
    return {"ok": True, "diagnosis": d, "model": c["model"], "parse": "json"}


@app.post("/reset")
async def reset(req: Request):
    """清空某个会话的历史（前端"新会话"按钮调用）。"""
    body = await req.json()
    thread_id = str(body.get("thread_id") or "default")
    if _graph is not None:
        try:
            await _graph.adelete_thread(thread_id)
        except Exception:
            return JSONResponse({"ok": False})
    return JSONResponse({"ok": True})


@app.get("/health")
async def health():
    tools_n = 0
    mcp_ok = False
    err = ""
    try:
        tools = await get_tools()
        tools_n, mcp_ok = len(tools), True
    except Exception as e:
        err = str(e)
    c = llm_cfg()
    return {
        "ok": mcp_ok and llm_ready(),
        "mcp": {"url": MCP_URL, "connected": mcp_ok, "tools": tools_n, "error": err},
        "llm": {"configured": bool(c["model"]), "model": c["model"] or None,
                "base_url": c["base_url"] or None, "source": c["source"]},
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=os.environ.get("AGENT_HOST", "127.0.0.1"),
                port=int(os.environ.get("AGENT_PORT", "8791")))
