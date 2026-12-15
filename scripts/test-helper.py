# The browser helper, end to end, in a real Chromium with the extension loaded: a practice vendor portal with a
# sign-in form and a report behind it; the platform (on a copy of the data) holds the vault entry and its steps.
#   python3 scripts/test-helper.py        (needs Python Playwright and its Chromium)
import json, os, shutil, subprocess, sys, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); EXT = os.path.join(ROOT, 'extension'); TMP = os.path.join(ROOT, '.data-test-helper'); PORT = 3996; B = f'http://127.0.0.1:{PORT}'
ok_n = [0, 0]
def ok(name, cond, detail=''):
    ok_n[0 if cond else 1] += 1; print(('PASS' if cond else 'FAIL') + '  ' + name + (f'  - {detail}' if detail else ''))

# ---- the practice vendor portal: a sign-in, a session cookie, a report only signed-in users can fetch
SEEN = {'login': None, 'download': 0}
class Portal(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, body, ctype='text/html', extra=None):
        self.send_response(code); self.send_header('content-type', ctype)
        for k, v in (extra or {}).items(): self.send_header(k, v)
        self.end_headers(); self.wfile.write(body.encode() if isinstance(body, str) else body)
    def do_GET(self):
        signed = 'sess=ok' in (self.headers.get('cookie') or '')
        if self.path.startswith('/login'): return self.send(200, '<html><body><form method="post" action="/login"><input id="userid" name="userid" placeholder="User ID"><input id="password" name="password" type="password"><button id="go">Sign in</button></form></body></html>')
        if self.path.startswith('/reports'): return self.send(200, '<html><body><h1>Reports</h1><a id="dl" href="/download/ledger.csv">Ledger balances</a></body></html>') if signed else self.send(302, '', extra={'location': '/login'})
        if self.path.startswith('/download/'):
            if not signed: return self.send(403, 'no')
            SEEN['download'] += 1; return self.send(200, 'Client Code,Client Name,Ledger Balance,As On Date\nZZHELP1,Nobody,1500,05/12/2026\n', 'text/csv', {'content-disposition': 'attachment; filename="ledger.csv"'})
        return self.send(404, 'no')
    def do_POST(self):
        n = int(self.headers.get('content-length') or 0); body = self.rfile.read(n).decode(); from urllib.parse import parse_qs; f = {k: v[0] for k, v in parse_qs(body).items()}; SEEN['login'] = f
        if f.get('userid') == 'firmuser' and f.get('password') == 'S3cret!pass': return self.send(302, '', extra={'location': '/reports', 'set-cookie': 'sess=ok; Path=/'})
        return self.send(401, 'bad')
portal = HTTPServer(('127.0.0.1', 0), Portal); PP = portal.server_address[1]; threading.Thread(target=portal.serve_forever, daemon=True).start(); PU = f'http://127.0.0.1:{PP}'

# ---- the platform on a copy of the data
shutil.rmtree(TMP, ignore_errors=True); shutil.copytree(os.path.join(ROOT, '.data'), TMP)
env = {**os.environ, 'DATA_DIR': TMP, 'MONGODB_URI': '', 'API_ONLY': '1', 'PORT': str(PORT), 'SCHEDULER': 'off'}
srv = subprocess.Popen(['node', 'server.js'], cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(240):
    try: urllib.request.urlopen(B + '/api/auth/me', timeout=1); break
    except Exception: time.sleep(0.25)
jar = {}
def call(method, path, body=None):
    req = urllib.request.Request(B + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'content-type': 'application/json', **({'cookie': jar['c']} if 'c' in jar else {})})
    try: res = urllib.request.urlopen(req)
    except urllib.error.HTTPError as e: res = e
    sc = res.headers.get('set-cookie');
    if sc and 'ws_token=' in sc: jar['c'] = sc.split(';')[0]
    t = res.read().decode(); return res.status, (json.loads(t) if t.startswith('{') or t.startswith('[') else t)
try:
    st, _ = call('POST', '/api/auth/login', {'email': 'admin@dicwealth.com', 'password': 'admin@123'}); ok('Admin signs in to the platform', st == 200)
    steps = [{'go': '/login'}, {'fill': '#userid', 'value': 'username'}, {'fill': '#password', 'value': 'password'}, {'click': '#go', 'navigates': True}, {'wait': 'a#dl'}, {'fetch': 'a#dl', 'name': 'ledger.csv'}]
    st, v = call('POST', '/api/e/vault', {'portal': 'Practice broker portal', 'url': f'{PU}/login', 'username': 'firmuser', 'secret': 'S3cret!pass', 'roles': ['ops'], 'recipe': steps}); ok('A vault entry with download steps is saved', st == 200, str(v)[:120])
    st, tk = call('POST', '/api/ext/token', {'ua': 'test'}); ok('A helper code is issued once', st == 200 and len(tk.get('token', '')) > 30)
    loads0 = call('GET', '/api/e/data_loads?limit=1')[1].get('total', 0)
    with sync_playwright() as p:
        prof = tempfile.mkdtemp(); ctx = p.chromium.launch_persistent_context(prof, channel='chromium', headless=True, args=[f'--disable-extensions-except={EXT}', f'--load-extension={EXT}'])
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker', timeout=15000)
        r = sw.evaluate('(a) => self.helper.connect(a)', {'origin': B, 'token': tk['token']}); ok('The helper connects with the code and sees the saved sign-ins', any(e['portal'] == 'Practice broker portal' for e in r['entries']), json.dumps(r)[:160])
        page = ctx.new_page(); page.goto(f'{PU}/login'); tab = sw.evaluate('async () => (await chrome.tabs.query({})).find((t) => /\\/login/.test(t.url)).id')
        e = sw.evaluate('(a) => self.helper.entries(a)', {'tabId': tab}); vid = next(x['id'] for x in e['entries'] if x['portal'] == 'Practice broker portal'); ok('On the portal\'s page only its own sign-in is offered, user name shortened', len(e['entries']) == 1 and e['entries'][0]['user'].endswith('…'), json.dumps(e)[:160])
        f = sw.evaluate('(a) => self.helper.fill(a)', {'id': vid, 'tabId': tab}); typ = page.get_attribute('#password', 'type'); val = page.input_value('#userid')
        ok('Sign in: the user name and password are filled, the password box stays hidden', f.get('ok') and typ == 'password' and val == 'firmuser' and page.input_value('#password') == 'S3cret!pass', json.dumps(f))
        page.click('#go'); page.wait_for_url('**/reports'); ok('The portal accepts the filled sign-in', SEEN['login'] == {'userid': 'firmuser', 'password': 'S3cret!pass'})
        other = ctx.new_page(); other.goto(B + '/api/auth/me'); tab2 = sw.evaluate('async () => (await chrome.tabs.query({})).find((t) => /auth\\/me/.test(t.url)).id')
        bad = sw.evaluate('(a) => self.helper.fill(a).then((x) => ({ ok: true, x }), (err) => ({ ok: false, error: String(err.message) }))', {'id': vid, 'tabId': tab2}); ok('The sign-in is refused on any other site', not bad['ok'] and 'only' in bad['error'], json.dumps(bad))
        ctx.clear_cookies(); page.goto(f'{PU}/login')
        run = sw.evaluate('(a) => self.helper.run(a).then((x) => ({ ok: true, x }), (err) => ({ ok: false, error: String(err.message) }))', {'id': vid, 'tabId': tab}); ok('Download steps: sign in, open the reports, fetch the file into the platform', run['ok'] and SEEN['download'] >= 1 and 'loaded' in ' '.join(run['x']['done']), json.dumps(run)[:220])
        ctx.close()
    st, dl = call('GET', '/api/e/data_loads?limit=3&sort=-at'); ok('The fetched file was loaded by the platform\'s uploader', st == 200 and any('ledger.csv' in d['file'] for d in dl['rows']), json.dumps([d['file'] for d in dl['rows']]))
    st, lg = call('GET', '/api/e/vault_log?limit=10&sort=-at'); acts = [x['action'] for x in lg.get('rows', [])]; ok('Every use is in the vault log: filled, refused elsewhere, file fetched', 'Filled' in acts and 'Denied' in acts and 'File fetched' in acts, json.dumps(acts))
finally:
    srv.terminate(); portal.shutdown(); shutil.rmtree(TMP, ignore_errors=True)
print(f'\n{ok_n[0]} passed, {ok_n[1]} failed'); sys.exit(1 if ok_n[1] else 0)
