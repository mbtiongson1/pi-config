"""Local-only fault injection against a copied Pi runtime.

Set PI_RESILIENCE_SANDBOX to the sandbox root (containing home/.pi/agent).
No real provider credentials or external networking are used.
"""
import json
import os
import queue
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SANDBOX = os.environ.get("PI_RESILIENCE_SANDBOX")


class ScriptedServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, actions, offline_seconds=0):
        super().__init__(("127.0.0.1", 0), Handler)
        self.actions = list(actions)
        self.offline_seconds = offline_seconds
        self.offline_start = None
        self.requests = []
        self.request_times = []
        self.blocked = threading.Event()
        self.release = threading.Event()
        self.lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        with self.server.lock:
            self.server.requests.append(json.loads(body))
            now = time.monotonic()
            self.server.request_times.append(now)
            if self.server.offline_seconds:
                if self.server.offline_start is None:
                    self.server.offline_start = now
                action = "reset" if now - self.server.offline_start < self.server.offline_seconds else "ok"
            else:
                action = self.server.actions.pop(0) if self.server.actions else "ok"
        if action == 'block':
            self.server.blocked.set()
            self.server.release.wait(30)
            self.connection.close()
            return
        if action == "reset":
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        if action in ("401", "429"):
            body = json.dumps({"error": {"message": "invalid authentication" if action == "401" else "rate limit"}}).encode()
            self.send_response(int(action))
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        if action in ("tool", "tool-offline"):
            command = "sleep 1; printf 'once\\n' >> effect.txt" if action == "tool-offline" else "printf 'once\\n' >> effect.txt"
            chunk = {"id": "mock-1", "object": "chat.completion.chunk", "created": 1, "model": "mock", "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": [{"index": 0, "id": "call-1", "type": "function", "function": {"name": "bash", "arguments": json.dumps({"command": command})}}]}, "finish_reason": None}]}
            self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
            chunk["choices"] = [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]
            self.wfile.write(("data: " + json.dumps(chunk) + "\n\ndata: [DONE]\n\n").encode())
            self.wfile.flush()
            if action == 'tool-offline':
                with self.server.lock:
                    self.server.offline_seconds = 2
                    self.server.offline_start = time.monotonic()
            return
        chunk = {"id": "mock-1", "object": "chat.completion.chunk", "created": 1,
                 "model": "mock", "choices": [{"index": 0, "delta": {"role": "assistant", "content": "RECOVERED"}, "finish_reason": None}]}
        self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
        self.wfile.flush()
        if action == "stream-reset":
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        chunk["choices"] = [{"index": 0, "delta": {}, "finish_reason": "stop"}]
        self.wfile.write(("data: " + json.dumps(chunk) + "\n\ndata: [DONE]\n\n").encode())
        self.wfile.flush()


@unittest.skipUnless(SANDBOX, "set PI_RESILIENCE_SANDBOX to a copied Pi sandbox")
class PiTransportTests(unittest.TestCase):
    def run_pi(self, actions, retries=2, enabled=True, offline_seconds=0, base_delay=20, max_delay=50):
        root = Path(SANDBOX).resolve()
        releases = root / "home/.pi/agent/install/releases"
        runtime = releases / "runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
        if not runtime.is_file():
            runtime = releases / "1.12.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
        self.assertTrue(runtime.is_file(), "sandbox Pi 1.12.0 runtime missing")
        server = ScriptedServer(actions, offline_seconds)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory(prefix="pi-resilience-test-", dir=root) as tmp:
                home = Path(tmp) / "home"
                agent = home / ".pi/agent"
                agent.mkdir(parents=True)
                (agent / "settings.json").write_text(json.dumps({"packages": [], "extensions": [], "retry": {"enabled": enabled, "maxRetries": retries, "baseDelayMs": base_delay, "maxAgentDelayMs": max_delay, "provider": {"maxRetries": 0}}}))
                (agent / "models.json").write_text(json.dumps({"providers": {"local-fault": {"baseUrl": "http://127.0.0.1:%d/v1" % server.server_port, "api": "openai-completions", "apiKey": "dummy", "models": [{"id": "mock"}]}}}))
                env = {"HOME": str(home), "PATH": os.environ["PATH"], "PI_CODING_AGENT_DIR": str(agent), "PI_OFFLINE": "1", "TMPDIR": tmp}
                # Termux needs its standard exec shim for /usr/bin/env shebangs in
                # child tool commands; never forward an arbitrary host preload.
                termux_prefix = "/data/data/com.termux/files/usr"
                termux_exec = termux_prefix + "/lib/libtermux-exec-ld-preload.so"
                if os.environ.get("PREFIX") == termux_prefix and os.environ.get("LD_PRELOAD") == termux_exec:
                    env.update(PREFIX=termux_prefix, LD_PRELOAD=termux_exec)
                for key in ("ANDROID_ROOT", "ANDROID_DATA"):
                    if key in os.environ:
                        env[key] = os.environ[key]
                result = subprocess.run(["node", str(runtime), "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files", "--provider", "local-fault", "--model", "mock", "--mode", "json", "-p", "Reply with RECOVERED"], cwd=tmp, env=env, text=True, capture_output=True, timeout=max(35, offline_seconds + 45))
                effect = Path(tmp) / "effect.txt"
                self.effect = effect.read_text() if effect.exists() else ""
                self.request_times = list(server.request_times)
                return result, list(server.requests)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def assistant_messages(self, result):
        events = [json.loads(line) for line in result.stdout.splitlines() if line.startswith("{")]
        return [event["message"] for event in events if event.get("type") == "message_end" and event.get("message", {}).get("role") == "assistant"]

    def assert_recovered(self, result):
        self.assertEqual(result.returncode, 0, result.stderr)
        messages = self.assistant_messages(result)
        self.assertTrue(messages, result.stderr)
        self.assertEqual(messages[-1]["stopReason"], "stop")
        self.assertTrue(any(part.get("text") == "RECOVERED" for part in messages[-1]["content"]))

    def test_installed_retry_classifier_transport_codes_and_permanent_errors(self):
        releases = Path(SANDBOX).resolve() / 'home/.pi/agent/install/releases'
        module = releases / 'runtime/node_modules/@earendil-works/pi-ai/dist/utils/retry.js'
        if not module.is_file():
            module = releases / '1.12.0/node_modules/@earendil-works/pi-ai/dist/utils/retry.js'
        self.assertTrue(module.is_file())
        script = '''const { isRetryableAssistantError: f } = await import(process.argv[1]);
const names = ['ECONNRESET','ECONNABORTED','ETIMEDOUT','EPIPE','EAI_AGAIN','getaddrinfo ENOTFOUND'];
console.log(JSON.stringify({transient:names.map(errorMessage => f({stopReason:'error',errorMessage})), auth:f({stopReason:'error',errorMessage:'401 invalid API key'}), quota:f({stopReason:'error',errorMessage:'429 insufficient_quota'}), aborted:f({stopReason:'aborted',errorMessage:'ECONNRESET'})}));'''
        proc = subprocess.run(['node', '--input-type=module', '-e', script, module.as_uri()], env={'PATH': os.environ['PATH'], 'HOME': str(Path(SANDBOX).resolve() / 'home')}, capture_output=True, text=True, timeout=20)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        result = json.loads(proc.stdout)
        self.assertEqual(result['transient'], [True] * 6)
        self.assertFalse(result['auth'])
        self.assertFalse(result['quota'])
        self.assertFalse(result['aborted'])

    def test_normal_connected_operation_uses_one_request(self):
        result, requests = self.run_pi(['ok'])
        self.assert_recovered(result)
        self.assertEqual(len(requests), 1)

    def test_connection_reset_is_retried(self):
        result, requests = self.run_pi(["reset", "ok"])
        self.assert_recovered(result)
        self.assertEqual(len(requests), 2)

    @unittest.skipUnless(os.environ.get('PI_RESILIENCE_EXPECT_JITTER') == '1', 'requires sandbox retry patch')
    def test_patched_agent_backoff_is_jittered_and_capped(self):
        result, requests = self.run_pi(['reset', 'reset', 'ok'], base_delay=1000, max_delay=2000)
        self.assert_recovered(result)
        self.assertEqual(len(requests), 3)
        events = [json.loads(line) for line in result.stdout.splitlines() if line.startswith('{')]
        delays = [event['delayMs'] for event in events if event.get('type') == 'auto_retry_start']
        self.assertEqual(len(delays), 2)
        self.assertTrue(500 <= delays[0] <= 1000, delays)
        self.assertTrue(1000 <= delays[1] <= 2000, delays)

    def test_disabled_retry_stops_on_reset(self):
        result, requests = self.run_pi(["reset", "ok"], enabled=False)
        self.assertEqual(len(requests), 1)
        self.assertEqual(self.assistant_messages(result)[-1]["stopReason"], "error")

    def test_auth_failure_is_not_retried(self):
        result, requests = self.run_pi(["401"])
        self.assertEqual(len(requests), 1)
        self.assertEqual(self.assistant_messages(result)[-1]["stopReason"], "error")

    def test_rate_limit_is_retried(self):
        result, requests = self.run_pi(["429", "ok"])
        self.assert_recovered(result)
        self.assertEqual(len(requests), 2)

    def test_repeated_connection_transitions_across_tool(self):
        result, requests = self.run_pi(['reset', 'tool', 'reset', 'ok'])
        self.assert_recovered(result)
        self.assertEqual(len(requests), 4)
        self.assertEqual(self.effect, 'once\n')
        self.assertTrue(any(message.get('role') == 'tool' for message in requests[-1]['messages']))

    def test_completed_tool_is_not_replayed_after_generation_reset(self):
        result, requests = self.run_pi(["tool", "reset", "ok"])
        self.assert_recovered(result)
        self.assertEqual(len(requests), 3)
        self.assertEqual(self.effect, "once\n")
        self.assertTrue(any(message.get("role") == "tool" for message in requests[-1]["messages"]))

    def test_outage_during_local_tool_preserves_completed_result(self):
        result, requests = self.run_pi(['tool-offline'], retries=12, base_delay=200, max_delay=500)
        self.assert_recovered(result)
        self.assertGreaterEqual(len(requests), 3)
        self.assertEqual(self.effect, 'once\n')
        self.assertTrue(any(message.get('role') == 'tool' for message in requests[-1]['messages']))

    def test_manual_session_reopen_after_parent_sigkill(self):
        # Diagnostic only: this test explicitly supplies a new prompt after the
        # kill. It does not establish automatic recovery or exactly-once effects.
        root = Path(SANDBOX).resolve()
        releases = root / 'home/.pi/agent/install/releases'
        cli = releases / 'runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'
        if not cli.is_file():
            cli = releases / '1.12.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'
        server = ScriptedServer(['tool', 'block', 'ok'])
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        proc = None
        try:
            with tempfile.TemporaryDirectory(prefix='pi-kill-test-', dir=root) as tmp:
                home = Path(tmp) / 'home'
                agent = home / '.pi/agent'
                agent.mkdir(parents=True)
                sessions = Path(tmp) / 'sessions'
                sessions.mkdir()
                (agent / 'settings.json').write_text(json.dumps({'packages': [], 'extensions': [], 'retry': {'enabled': False, 'provider': {'maxRetries': 0}}}))
                (agent / 'models.json').write_text(json.dumps({'providers': {'local-fault': {'baseUrl': f'http://127.0.0.1:{server.server_port}/v1', 'api': 'openai-completions', 'apiKey': 'dummy', 'models': [{'id': 'mock'}]}}}))
                env = {'HOME': str(home), 'PATH': os.environ['PATH'], 'PI_CODING_AGENT_DIR': str(agent), 'PI_OFFLINE': '1', 'TMPDIR': tmp}
                termux_prefix = '/data/data/com.termux/files/usr'
                termux_exec = termux_prefix + '/lib/libtermux-exec-ld-preload.so'
                if os.environ.get('PREFIX') == termux_prefix and os.environ.get('LD_PRELOAD') == termux_exec:
                    env.update(PREFIX=termux_prefix, LD_PRELOAD=termux_exec)
                common = ['node', str(cli), '--no-extensions', '--no-mcp', '--no-skills', '--no-context-files', '--provider', 'local-fault', '--model', 'mock', '--session-dir', str(sessions)]
                proc = subprocess.Popen(common + ['-p', 'Perform the requested one-time operation'], cwd=tmp, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                self.assertTrue(server.blocked.wait(25), 'Pi never reached the held post-tool request')
                proc.kill()  # Exact owned Pi process only; no process-group signaling.
                proc.wait(timeout=10)
                server.release.set()
                files = list(sessions.glob('*.jsonl'))
                self.assertEqual(len(files), 1, files)
                reopened = subprocess.run(common + ['--session', str(files[0]), '--mode', 'json', '-p', 'Reconcile saved context; do not repeat completed operations.'], cwd=tmp, env=env, text=True, capture_output=True, timeout=30)
                self.assert_recovered(reopened)
                self.assertEqual((Path(tmp) / 'effect.txt').read_text(), 'once\n')
                self.assertEqual(len(server.requests), 3)
                self.assertTrue(any(message.get('role') == 'tool' for message in server.requests[-1]['messages']))
                self.assertIn('Perform the requested one-time operation', json.dumps(server.requests[-1]['messages']))
        finally:
            server.release.set()
            if proc and proc.poll() is None:
                proc.kill()
                proc.wait()
            server.shutdown()
            server.server_close()
            thread.join()

    def test_cancel_during_retry_backoff(self):
        root = Path(SANDBOX).resolve()
        releases = root / 'home/.pi/agent/install/releases'
        cli = releases / 'runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'
        if not cli.is_file():
            cli = releases / '1.12.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'
        server = ScriptedServer(['reset', 'ok'])
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        proc = None
        try:
            with tempfile.TemporaryDirectory(prefix='pi-cancel-test-', dir=root) as tmp:
                home = Path(tmp) / 'home'
                agent = home / '.pi/agent'
                agent.mkdir(parents=True)
                (agent / 'settings.json').write_text(json.dumps({'packages': [], 'extensions': [], 'retry': {'enabled': True, 'maxRetries': 10, 'baseDelayMs': 10000, 'maxAgentDelayMs': 10000, 'provider': {'maxRetries': 0}}}))
                (agent / 'models.json').write_text(json.dumps({'providers': {'local-fault': {'baseUrl': f'http://127.0.0.1:{server.server_port}/v1', 'api': 'openai-completions', 'apiKey': 'dummy', 'models': [{'id': 'mock'}]}}}))
                env = {'HOME': str(home), 'PATH': os.environ['PATH'], 'PI_CODING_AGENT_DIR': str(agent), 'PI_OFFLINE': '1', 'TMPDIR': tmp}
                proc = subprocess.Popen(['node', str(cli), '--mode', 'rpc', '--no-extensions', '--no-mcp', '--no-skills', '--no-context-files', '--provider', 'local-fault', '--model', 'mock'], cwd=tmp, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1)
                events = queue.Queue()
                def read_events():
                    for line in proc.stdout:
                        try:
                            events.put(json.loads(line))
                        except json.JSONDecodeError:
                            pass
                reader = threading.Thread(target=read_events, daemon=True)
                reader.start()
                proc.stdin.write(json.dumps({'id': 'prompt', 'type': 'prompt', 'message': 'test cancellation'}) + '\n')
                proc.stdin.flush()
                deadline = time.monotonic() + 20
                while True:
                    event = events.get(timeout=max(0.1, deadline - time.monotonic()))
                    if event.get('type') == 'auto_retry_start':
                        break
                proc.stdin.write(json.dumps({'id': 'abort', 'type': 'abort'}) + '\n')
                proc.stdin.flush()
                deadline = time.monotonic() + 10
                while True:
                    event = events.get(timeout=max(0.1, deadline - time.monotonic()))
                    if event.get('type') == 'agent_settled':
                        self.assertTrue(event.get('aborted'), event)
                        break
                self.assertEqual(len(server.requests), 1)
                proc.stdin.close()
                proc.wait(timeout=10)
                reader.join(timeout=2)
        finally:
            if proc:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
                if proc.stdin and not proc.stdin.closed:
                    proc.stdin.close()
                if proc.stdout and not proc.stdout.closed:
                    proc.stdout.close()
            server.shutdown()
            server.server_close()
            thread.join()

    def test_stream_disconnect(self):
        result, requests = self.run_pi(["stream-reset", "ok"])
        self.assertEqual(len(requests), 2)
        self.assert_recovered(result)


@unittest.skipUnless(SANDBOX and os.environ.get("PI_RESILIENCE_LONG_FAULTS") == "1", "set PI_RESILIENCE_LONG_FAULTS=1 for real-time outage tests")
class LongOfflineTests(unittest.TestCase):
    def test_four_offline_durations(self):
        def exercise(duration):
            case = PiTransportTests()
            result, requests = case.run_pi([], retries=100, offline_seconds=duration, base_delay=1000, max_delay=5000)
            case.assert_recovered(result)
            elapsed = case.request_times[-1] - case.request_times[0]
            self.assertGreaterEqual(elapsed, duration)
            # Limit upper request count to detect accidental rapid retry loops.
            # The patched policy may use 50% of the five-second cap.
            self.assertLessEqual(len(requests), int(duration / 2.4) + 5)
            return duration, len(requests), round(elapsed, 1)
        # Serial execution keeps Termux resource use bounded while testing real time.
        with ThreadPoolExecutor(max_workers=1) as executor:
            receipts = list(executor.map(exercise, [10, 30, 120, 300]))
        print("outage receipts (seconds, requests, elapsed):", receipts, flush=True)


if __name__ == "__main__":
    unittest.main()
