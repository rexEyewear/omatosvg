#!/usr/bin/env python3
"""Serve the frame capture prototype to a phone on the same Wi-Fi.

    python3 serve.py            # HTTPS on port 8443 (self-signed cert, live camera works)
    python3 serve.py --http     # plain HTTP on port 8080 (camera-app fallback only)

Nothing is uploaded: the server only hands out the app files. Photos are
processed and stored on the phone and leave it only when you export the zip.
Needs Python 3 and, for HTTPS, the `openssl` command (built into macOS and Linux).
"""
import http.server, os, socket, ssl, subprocess, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
CERTS = os.path.join(ROOT, '.certs')


def lan_ips():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('10.255.255.255', 1))  # no packet is sent; picks the outbound interface
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    return sorted(ip for ip in ips if not ip.startswith('127.')) or ['127.0.0.1']


def ensure_cert(ips):
    os.makedirs(CERTS, exist_ok=True)
    crt, key = os.path.join(CERTS, 'dev.crt'), os.path.join(CERTS, 'dev.key')
    if not (os.path.exists(crt) and os.path.exists(key)):
        san = ','.join(['DNS:localhost', 'IP:127.0.0.1'] + [f'IP:{ip}' for ip in ips])
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
                        '-keyout', key, '-out', crt, '-subj', '/CN=frame-capture-local',
                        '-addext', f'subjectAltName={san}'], check=True, capture_output=True)
    return crt, key


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write('  ' + (fmt % args) + '\n')


Handler.extensions_map.update({'.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json'})


def main():
    use_http = '--http' in sys.argv
    port = 8080 if use_http else 8443
    for a in sys.argv[1:]:
        if a.isdigit():
            port = int(a)
    ips = lan_ips()
    srv = http.server.ThreadingHTTPServer(('0.0.0.0', port), Handler)
    scheme = 'http'
    if not use_http:
        crt, key = ensure_cert(ips)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(crt, key)
        srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
        scheme = 'https'
    print('\nFrame capture prototype is running. On your phone (same Wi-Fi), open:\n')
    for ip in ips:
        print(f'    {scheme}://{ip}:{port}/')
    if not use_http:
        print('\nThe certificate is self-signed, so the phone shows a warning once.')
        print('  iPhone (Safari): Show Details > visit this website > Visit Website.')
        print('  Android (Chrome): Advanced > Proceed.')
    else:
        print('\nPlain HTTP: live camera and auto capture are blocked by the browser;')
        print('use the "Camera app" button on each step.')
    print('\nPrintable reference: add print.html to the address. Ctrl+C to stop.\n')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
