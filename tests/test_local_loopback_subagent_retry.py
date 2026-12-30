#!/usr/bin/env python3
"""Opt-in real Pi + pi-subagent retry integration test; loopback only.

Run: PI_LOCAL_SUBAGENT_INTEGRATION=1 python3 -m unittest tests.test_local_loopback_subagent_retry -v
Requires the prebuilt sandbox at $PI_RESILIENCE_BUILDER.
No install, remote calls, or mutation of the builder tree is performed.
"""
import http.server
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest

BUILDER = Path(os.environ.get("PI_RESILIENCE_BUILDER", "__sandbox_not_configured__"))
RUNTIME = BUILDER / "home/.pi/agent/install/releases/runtime"
EXT = BUILDER / "home/.pi/agent/node_modules/@parke.dev/pi-subagent/extensions/subagent.ts"
CLI = RUNTIME / "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"

class FakeOpenAI(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    def __init__(self, address):
        super().__init__(address, Handler)
        self.lock = threading.Lock()
        self.worker_first = set()
        self.worker_attempts = {}
        self.parent_requests = 0
        self.parent_times = []
        self.max_active = 0
        self.active = 0
        self.gate = threading.Event()
        self.assignments = []

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *_): pass
    def do_POST(self):
        if self.path not in ("/v1/chat/completions", "/chat/completions"):
            self.send_error(404); return
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
        messages = body.get("messages", [])
        corpus = json.dumps(messages, ensure_ascii=False)
        with self.server.lock:
            # Child prompts contain a unique assignment marker; parent's initial prompt does not.
            worker = None if any(m.get("role") == "tool" for m in messages) else next((f"LOOPBACK-WORKER-{i}" for i in range(1, 6) if f"LOOPBACK-WORKER-{i}" in corpus), None)
            if worker:
                n = self.server.worker_attempts.get(worker, 0) + 1
                self.server.worker_attempts[worker] = n
                if n == 1:
                    # Real HTTP connection reset, one per child identity.
                    self.close_connection = True
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.connection.close()
                    return
                self.server.active += 1
                self.server.max_active = max(self.server.max_active, self.server.active)
                if self.server.active >= 5:
                    self.server.gate.set()
            else:
                self.server.parent_requests += 1
                self.server.parent_times.append(time.monotonic())
                parent = self.server.parent_requests
        if worker:
            # Hold all successful child requests open so slow Termux startup cannot
            # make a genuinely parallel run appear serial. The wait is bounded.
            self.server.gate.wait(20)
            content = f"RESULT {worker} attempts={n}"
            with self.server.lock: self.server.active -= 1
            response = {"id":"chatcmpl-worker", "object":"chat.completion", "choices":[{"index":0,"message":{"role":"assistant","content":content},"finish_reason":"stop"}]}
        elif parent == 2 and os.environ.get('PI_LOOPBACK_PARENT_RESET') == '1':
            # Reset the parent's first request after the five-worker tool completed.
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        elif parent == 1:
            # Ask the actual extension tool to run five independent tasks.
            tool = next((x for x in body.get("tools", []) if x.get("function", {}).get("name") == "subagent"), None)
            if not tool:
                response = {"id":"chatcmpl-no-tool", "object":"chat.completion", "choices":[{"index":0,"message":{"role":"assistant","content":"Extension tool missing"},"finish_reason":"stop"}]}
            else:
                retries = 1 if os.environ.get('PI_LOOPBACK_FAILURE_TEST') == '1' else 0
                args = {"tasks":[{"task":f"Return exactly LOOPBACK-WORKER-{i}; do not use tools.","description":f"LOOPBACK-WORKER-{i}","model":"openai/local-test","fallback_models":[],"max_retries":retries} for i in range(1,6)]}
                response = {"id":"chatcmpl-parent", "object":"chat.completion", "choices":[{"index":0,"message":{"role":"assistant","content":None,"tool_calls":[{"id":"call-five-workers","type":"function","function":{"name":"subagent","arguments":json.dumps(args)}}]},"finish_reason":"tool_calls"}]}
        else:
            # Parent's final response is collected from the tool output.
            toolout = " ".join(m.get("content","") for m in messages if m.get("role") == "tool")
            self.server.assignments = [f"LOOPBACK-WORKER-{i}" for i in range(1,6) if f"LOOPBACK-WORKER-{i}" in toolout]
            response = {"id":"chatcmpl-done", "object":"chat.completion", "choices":[{"index":0,"message":{"role":"assistant","content":toolout},"finish_reason":"stop"}]}
        choice = response["choices"][0]
        message = choice["message"]
        delta = {"role": "assistant"}
        if message.get("content") is not None:
            delta["content"] = message["content"]
        if message.get("tool_calls"):
            delta["tool_calls"] = [{"index": i, **call} for i, call in enumerate(message["tool_calls"])]
        chunk = {"id": response["id"], "object": "chat.completion.chunk", "created": 1, "model": "local-test", "choices": [{"index": 0, "delta": delta, "finish_reason": None}]}
        final = {**chunk, "choices": [{"index": 0, "delta": {}, "finish_reason": choice["finish_reason"]}]}
        payload = "data: " + json.dumps(chunk) + "\n\ndata: " + json.dumps(final) + "\n\ndata: [DONE]\n\n"
        self.send_response(200); self.send_header("Content-Type","text/event-stream"); self.send_header("Cache-Control","no-cache"); self.send_header("Content-Length",str(len(payload.encode()))); self.end_headers(); self.wfile.write(payload.encode())

@unittest.skipUnless(os.environ.get("PI_LOCAL_SUBAGENT_INTEGRATION") == "1", "opt-in integration test")
class LoopbackRetryIntegration(unittest.TestCase):
    def test_parent_five_real_workers_retry_without_fallback(self):
        self.assertTrue(os.environ.get('PI_RESILIENCE_BUILDER'), 'set PI_RESILIENCE_BUILDER to a sandbox root')
        self.assertTrue(CLI.is_file(), f"Pi 1.12.0 CLI missing: {CLI}")
        self.assertTrue(EXT.is_file(), f"pi-subagent extension missing: {EXT}")
        package = json.loads((EXT.parents[1] / "package.json").read_text())
        self.assertEqual(package["version"], "0.8.0")
        srv = FakeOpenAI(("127.0.0.1", 0)); thread = threading.Thread(target=srv.serve_forever, daemon=True); thread.start()
        try:
            with tempfile.TemporaryDirectory(prefix="pi-local-subagent-") as td:
                root = Path(td); home = root / "home"; agent = home / ".pi/agent"; agent.mkdir(parents=True)
                # Isolated minimal model catalog; no auth file or inherited credentials.
                models = {"providers":{"openai":{"baseUrl":f"http://127.0.0.1:{srv.server_port}/v1","api":"openai-completions","apiKey":"loopback-no-secret","models":[{"id":"local-test","name":"Loopback test","contextWindow":8192,"maxTokens":512}]}}}
                (agent / "models.json").write_text(json.dumps(models))
                failure_test = os.environ.get('PI_LOOPBACK_FAILURE_TEST') == '1'
                (agent / "settings.json").write_text(json.dumps({"packages":[],"extensions":[],"retry":{"enabled":not failure_test,"maxRetries":4,"baseDelayMs":200,"maxAgentDelayMs":500,"provider":{"maxRetries":0}}}))
                (home / ".pi/subagent.json").parent.mkdir(parents=True, exist_ok=True)
                (home / ".pi/subagent.json").write_text(json.dumps({"maxRetries":0,"maxActiveProcesses":5,"maxGlobalActive":8,"defaultTimeoutMs":60000,"stallAfterMs":45000,"stallKillAfterMs":0,"taskDefaults":{"general":{"fallbackModels":[]}}}))
                env={"PATH":os.environ.get("PATH","/usr/bin:/bin"),"HOME":str(home),"PI_CODING_AGENT_DIR":str(agent),"PI_CODING_AGENT_SESSION_DIR":str(root/"sessions"),"PI_OFFLINE":"1","OPENAI_API_KEY":"loopback-no-secret","TMPDIR":str(root/"tmp"),"XDG_CONFIG_HOME":str(root/"config"),"XDG_CACHE_HOME":str(root/"cache"),"XDG_DATA_HOME":str(root/"data")}
                for x in ("TMPDIR","XDG_CONFIG_HOME","XDG_CACHE_HOME","XDG_DATA_HOME"): Path(env[x]).mkdir()
                proc=subprocess.run(["node",str(CLI),"--mode","json","--print","--model","openai/local-test","--extension",str(EXT),"--no-mcp","--no-skills","--no-prompt-templates","Run subagent tool once with five tasks. Preserve each LOOPBACK-WORKER-N result. Return all five results."],cwd=root,env=env,text=True,capture_output=True,timeout=120)
                self.assertEqual(proc.returncode,0,f"Pi failed ({proc.returncode}); stdout={proc.stdout[-4000:]} stderr={proc.stderr[-4000:]}")
                expected = 1 if failure_test else 2
                self.assertEqual(srv.worker_attempts,{f"LOOPBACK-WORKER-{i}":expected for i in range(1,6)},f"Expected one reset then one success for each actual worker; observed {srv.worker_attempts}; parent_requests={srv.parent_requests}; assignments={srv.assignments}; stdout={proc.stdout[-2000:]}; stderr={proc.stderr[-2000:]}")
                if failure_test:
                    return  # All five workers failed once; no automatic replacements were launched.
                self.assertGreaterEqual(srv.max_active,5,f"Five concurrent child requests not observed (max={srv.max_active})")
                self.assertEqual(srv.parent_requests, 3 if os.environ.get('PI_LOOPBACK_PARENT_RESET') == '1' else 2)
                self.assertEqual(len(srv.assignments),5,f"Expected five returned assignments, got {srv.assignments}")
                self.assertEqual(len(set(srv.assignments)),5)
                events = [json.loads(line) for line in proc.stdout.splitlines() if line.startswith('{')]
                if os.environ.get('PI_LOOPBACK_PARENT_RESET') == '1':
                    delays = [e['delayMs'] for e in events if e.get('type') == 'auto_retry_start']
                    self.assertEqual(len(delays), 1, delays)
                    self.assertTrue(100 <= delays[0] <= 200, delays)
                    actual = srv.parent_times[-1] - srv.parent_times[-2]
                    self.assertGreaterEqual(actual + 0.05, delays[0] / 1000)
                    self.assertLess(actual, 10)
                tool_results = [event.get('message', {}) for event in events if event.get('type') == 'message_end' and event.get('message', {}).get('role') == 'toolResult']
                results = [result for event in tool_results for result in event.get('details', {}).get('results', [])]
                self.assertEqual(len(results), 5, f'Expected five actual worker result records, got {len(results)}')
                self.assertTrue(all(r.get('state') == 'completed' and r.get('sessionId') and r.get('attempts', 1) == 1 for r in results), results)
                self.assertEqual(len({r['sessionId'] for r in results}), 5)
                # Direct worker PIDs only: descendants and crash cleanup need separate tests.
                for record in results:
                    pid = record.get('process', {}).get('pid')
                    self.assertIsInstance(pid, int, record)
                    try:
                        os.kill(pid, 0)
                    except ProcessLookupError:
                        pass
                    else:
                        self.fail(f'worker PID {pid} still exists after completion')
        finally:
            srv.shutdown(); srv.server_close()

if __name__ == "__main__": unittest.main()
