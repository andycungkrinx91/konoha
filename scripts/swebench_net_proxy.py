#!/usr/bin/env python3
"""Host-side AF_UNIX HTTP CONNECT proxy enforcing an exact Google API allowlist."""

import argparse
import ctypes
import errno
import ipaddress
import os
import selectors
import signal
import socket
import sys
import threading
import time

ALLOWED_HOSTS = frozenset(
    {
        "daily-cloudcode-pa.googleapis.com",
        "cloudcode-pa.googleapis.com",
        "aicode.googleapis.com",
        "oauth2.googleapis.com",
        "www.googleapis.com",
        "play.googleapis.com",
        "generativelanguage.googleapis.com",
    }
)
MAX_HEADER_BYTES = 8192
HTTP_FORBIDDEN = (
    b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
)
HTTP_BAD_GATEWAY = (
    b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
)
HTTP_ESTABLISHED = b"HTTP/1.1 200 Connection Established\r\n\r\n"


def set_parent_death_signal() -> None:
    if sys.platform.startswith("linux"):
        ctypes.CDLL("libc.so.6").prctl(1, signal.SIGTERM)


def is_public_ip(raw_ip: str) -> bool:
    ip_obj = ipaddress.ip_address(raw_ip.split("%", 1)[0])
    mapped = getattr(ip_obj, "ipv4_mapped", None)
    if mapped is not None:
        ip_obj = mapped
    return not (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
        or not ip_obj.is_global
    )


def parse_connect_host(header_bytes: bytes) -> str | None:
    first_line = header_bytes.split(b"\r\n", 1)[0].decode("ascii", errors="strict")
    parts = first_line.split(" ")
    if len(parts) != 3:
        return None
    method, target, proto = parts
    if method != "CONNECT" or proto not in ("HTTP/1.0", "HTTP/1.1"):
        return None
    host, sep, port_str = target.rpartition(":")
    if not sep or port_str != "443":
        return None
    host_norm = host.lower()
    if host_norm not in ALLOWED_HOSTS:
        return None
    return host_norm


def connect_allowed_upstream(host: str) -> socket.socket:
    infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    if not infos:
        raise OSError(f"No DNS results for {host}")
    for _, _, _, _, sockaddr in infos:
        if not is_public_ip(sockaddr[0]):
            raise PermissionError(f"Blocked non-public address for {host}")
    last_err: OSError | None = None
    for family, socktype, proto, _, sockaddr in infos:
        upstream = socket.socket(family, socktype, proto)
        upstream.settimeout(10.0)
        try:
            upstream.connect(sockaddr)
            upstream.settimeout(60.0)
            return upstream
        except OSError as exc:
            last_err = exc
            upstream.close()
    raise last_err or OSError(f"Connect failed for {host}")


def read_http_header(client: socket.socket) -> tuple[bytes, bytes]:
    buf = bytearray()
    while b"\r\n\r\n" not in buf:
        chunk = client.recv(4096)
        if not chunk:
            return (bytes(buf), b"")
        buf.extend(chunk)
        if len(buf) > MAX_HEADER_BYTES:
            raise ValueError("Header exceeded max size")
    idx = buf.index(b"\r\n\r\n") + 4
    return (bytes(buf[:idx]), bytes(buf[idx:]))


def close_pair(sock_a: socket.socket, sock_b: socket.socket | None) -> None:
    for sock in (sock_a, sock_b):
        if sock is None:
            continue
        try:
            sock.close()
        except OSError as exc:
            if exc.errno not in (errno.EBADF, errno.ENOTCONN):
                sys.stderr.write(f"Close socket warning: {exc.errno}\n")


def shutdown_write(sock: socket.socket) -> None:
    try:
        sock.shutdown(socket.SHUT_WR)
    except OSError as exc:
        if exc.errno not in (errno.EBADF, errno.ENOTCONN, errno.EPIPE):
            sys.stderr.write(f"Shutdown write warning: {exc.errno}\n")


def forward_once(
    sel: selectors.BaseSelector,
    peers: dict[socket.socket, socket.socket],
    src: socket.socket,
) -> None:
    dst = peers.get(src)
    if dst is None:
        return
    data = src.recv(32768)
    if not data:
        sel.unregister(src)
        peers.pop(src, None)
        shutdown_write(dst)
        return
    dst.setblocking(True)
    dst.sendall(data)
    dst.setblocking(False)


def relay_bidir(client: socket.socket, remote: socket.socket) -> None:
    sel = selectors.DefaultSelector()
    peers = {client: remote, remote: client}
    for sock in peers:
        sock.setblocking(False)
        sel.register(sock, selectors.EVENT_READ)
    try:
        while peers:
            events = sel.select(timeout=60.0)
            if not events:
                break
            for key, _ in events:
                forward_once(sel, peers, key.fileobj)  # type: ignore[arg-type]
    finally:
        sel.close()


def send_bad_gateway(client: socket.socket) -> None:
    try:
        client.sendall(HTTP_BAD_GATEWAY)
    except OSError as exc:
        if exc.errno not in (errno.EBADF, errno.ECONNRESET, errno.EPIPE):
            sys.stderr.write(f"Proxy reply warning: {exc.errno}\n")


def handle_client(client: socket.socket) -> None:
    remote: socket.socket | None = None
    client.settimeout(10.0)
    try:
        header, extra = read_http_header(client)
        if not header:
            return
        host = parse_connect_host(header)
        if host is None:
            client.sendall(HTTP_FORBIDDEN)
            return
        remote = connect_allowed_upstream(host)
        client.sendall(HTTP_ESTABLISHED)
        if extra:
            remote.sendall(extra)
        relay_bidir(client, remote)
    except PermissionError:
        client.sendall(HTTP_FORBIDDEN)
    except (OSError, ValueError, UnicodeDecodeError):
        if remote is None:
            send_bad_gateway(client)
    finally:
        close_pair(client, remote)


def run_server(socket_path: str) -> int:
    if os.path.exists(socket_path):
        os.unlink(socket_path)
    stopping = threading.Event()

    def on_signal(_signum: int, _frame: object) -> None:
        stopping.set()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    prev_umask = os.umask(0o077)
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        srv.bind(socket_path)
        srv.listen(64)
        srv.settimeout(0.25)
    finally:
        os.umask(prev_umask)

    try:
        while not stopping.is_set():
            try:
                client, _ = srv.accept()
            except TimeoutError:
                continue
            threading.Thread(target=handle_client, args=(client,), daemon=True).start()
    finally:
        srv.close()
        if os.path.exists(socket_path):
            os.unlink(socket_path)
    return 0


def probe_socket(socket_path: str, timeout_ms: int) -> int:
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    last_err = ""
    while time.monotonic() < deadline:
        client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            client.settimeout(0.5)
            client.connect(socket_path)
            return 0
        except OSError as exc:
            last_err = str(exc)
        finally:
            client.close()
        time.sleep(0.02)
    if last_err:
        sys.stderr.write(f"Net proxy probe timeout: {last_err}\n")
    return 1


def main() -> int:
    set_parent_death_signal()
    parser = argparse.ArgumentParser()
    parser.add_argument("--socket", required=True)
    parser.add_argument("--probe", action="store_true")
    parser.add_argument("--timeout-ms", type=int, default=5000)
    args = parser.parse_args()
    if args.probe:
        return probe_socket(args.socket, args.timeout_ms)
    return run_server(args.socket)


if __name__ == "__main__":
    sys.exit(main())
