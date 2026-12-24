"""Renew both production sites via HTTP-01, without starting a Docker container."""
import argparse
import ctypes
import fcntl
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / ".config/acme-host"
TLS = ROOT / "ssl"
FRONTEND = "vasp-visualizer-frontend-1"
SITES = {
    "scivisualizer.com": (TLS / "scivisualizer.com.crt", TLS / "scivisualizer.com.key"),
    "eliangai.com": (TLS / "eliangai.com/fullchain.pem", TLS / "eliangai.com/privkey.pem"),
}


def log(*args):
    print(datetime.now(timezone.utc).isoformat(timespec="seconds"), *args, flush=True)


def run(*cmd):
    return subprocess.run(cmd, check=True, stdout=subprocess.PIPE, timeout=20).stdout


@contextmanager
def lock_directory(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def obtain(domain, dry_run):
    # A staging account, staging server and separate files prevent a rehearsal
    # from touching production. Never silently register a new production lineage.
    state = STATE / ("staging" if dry_run else "production")
    ca = "acme-staging-v02" if dry_run else "acme-v02"
    cert = state / "certificates" / (domain + ".crt")
    key = cert.with_suffix(".key")
    if not dry_run and not cert.is_file():
        raise RuntimeError("Missing production lineage. See the ACME installation guide.")
    action = ["renew", "--days", "365" if dry_run else "30", "--no-random-sleep"]
    if dry_run and not cert.is_file():
        action = ["run"]
    cmd = [STATE / "bin/lego", "--path", state, "--accept-tos", "--email", "support@eliangai.com",
           "--server", f"https://{ca}.api.letsencrypt.org/directory", "--key-type", "ec256",
           "--http", "--http.webroot", TLS / "acme-webroot", "--http-timeout", "45",
           "-d", domain, "-d", "www." + domain, *action]
    # Nginx must be able to read individual challenge files. Account and
    # certificate files are kept under the deploy user's private state folder.
    with (state / (domain + ".log")).open("w") as out:
        subprocess.run(cmd, check=True, stdout=out, stderr=out, timeout=300, umask=0o022)
    return cert, key


def validate(domain, cert, key, staging=False):
    details = run("openssl", "x509", "-in", cert, "-noout", "-issuer", "-enddate",
                  "-ext", "subjectAltName").decode()
    if set(re.findall(r"DNS:([^,\s]+)", details)) != {domain, "www." + domain}:
        raise RuntimeError("Unexpected certificate names")
    if ("(STAGING)" in details) != staging:
        raise RuntimeError("Unexpected certificate authority")
    run("openssl", "x509", "-in", cert, "-noout", "-checkend", str(86400 * 7))
    if run("openssl", "x509", "-in", cert, "-noout", "-pubkey") != run(
            "openssl", "pkey", "-in", key, "-pubout"):
        raise RuntimeError("Certificate and key do not match")
    if not staging:
        run("openssl", "verify", "-purpose", "sslserver", "-verify_hostname", domain,
            "-untrusted", cert, cert)
    log(domain, "staging" if staging else "trusted", details.splitlines()[1])


def check_live(domain, cert):
    expected = run("openssl", "x509", "-in", cert, "-outform", "DER")
    ctx = ssl.create_default_context()
    for name in (domain, "www." + domain):
        with socket.create_connection(("127.0.0.1", 443), timeout=4) as sock:
            with ctx.wrap_socket(sock, server_hostname=name) as tls:
                if tls.getpeercert(binary_form=True) != expected:
                    raise RuntimeError(f"Unexpected certificate served for {name}")


def reload_and_verify(domain, cert):
    run("docker", "kill", "--signal=HUP", FRONTEND)
    for attempt in range(20):
        time.sleep(0.5)
        try:
            check_live(domain, cert)
            return
        except (OSError, RuntimeError):
            if attempt == 19:
                raise


def exchange(first, second):
    # Ubuntu renameat2(RENAME_EXCHANGE) keeps each path present even when the
    # old Certbot key is root-owned. No private key is sent off the server.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(first), -100, os.fsencode(second), 2):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


def publish(domain, source):
    dest = SITES[domain]
    if any(not p.is_file() or p.is_symlink() for p in dest):
        raise RuntimeError("Unexpected live certificate paths")
    with lock_directory(ROOT / ".config"):
        if all(p.stat().st_uid == os.getuid() and p.read_bytes() == q.read_bytes()
               for p, q in zip(dest, source)):
            try:
                check_live(domain, dest[0])
                log(domain, "already serving current chain")
            except (OSError, RuntimeError):
                reload_and_verify(domain, dest[0])
                log(domain, "reloaded existing chain")
            return
        if b"nginx: master process" not in run("docker", "top", FRONTEND, "-eo", "pid,cmd"):
            raise RuntimeError("Nginx master unavailable")
        backups = STATE / "backups"
        backups.mkdir(exist_ok=True)
        folder = Path(tempfile.mkdtemp(prefix=domain + "-" + time.strftime("%Y%m%d-%H%M%S-"), dir=backups))
        staged = [folder / p.name for p in dest]
        for src, tmp, mode in zip(source, staged, [0o644, 0o600]):
            shutil.copyfile(src, tmp)
            tmp.chmod(mode)
        validate(domain, *staged)
        replaced = []
        try:
            for tmp, live in zip(staged, dest):
                exchange(tmp, live)
                replaced.append((tmp, live))
            reload_and_verify(domain, dest[0])
            log(domain, "deployed and verified; previous files:", folder)
        except BaseException:
            for tmp, live in reversed(replaced):
                exchange(tmp, live)
            log(domain, "restored previous files")
            if replaced:
                reload_and_verify(domain, dest[0])
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Request staging renewals only")
    args = parser.parse_args()
    os.umask(0o077)
    if STATE.stat().st_uid != os.getuid() or STATE.stat().st_mode & 0o077:
        raise RuntimeError("ACME state must be private to the deployment user")
    failed = False
    with lock_directory(STATE):
        for domain in SITES:
            try:
                pair = obtain(domain, args.dry_run)
                validate(domain, *pair, staging=args.dry_run)
                if not args.dry_run:
                    publish(domain, pair)
            except Exception as error:
                log(domain, "ERROR", error)
                failed = True
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
