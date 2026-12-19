#!/usr/bin/env python3
"""Write a hashed one-time D1 reset request and copy its token to the clipboard."""

from __future__ import annotations

import argparse
import hashlib
import os
import secrets
import subprocess
import sys
import time
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def protect_private_file(path: Path) -> None:
    if os.name == "nt":
        identity = subprocess.run(
            ["whoami"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        result = subprocess.run(
            ["icacls", str(path), "/inheritance:r", "/grant:r", f"{identity}:(F)"],
            capture_output=True,
            text=True,
        )
        if result.returncode:
            raise OSError("Windows could not restrict the private file ACL.")
        return
    os.chmod(path, 0o600)


def copy_token_to_clipboard(token: str) -> None:
    if os.name != "nt":
        raise OSError("Clipboard token transfer is supported only on Windows.")
    subprocess.run(
        ["clip.exe"],
        input=token,
        check=True,
        capture_output=True,
        text=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user-id", required=True, type=int)
    parser.add_argument("--output", required=True, help="Private SQL file path outside the project")
    parser.add_argument(
        "--copy-token-to-clipboard",
        action="store_true",
        required=True,
        help="Explicitly copy the one-time token to the Windows clipboard; never write it to disk",
    )
    args = parser.parse_args()
    if args.user_id <= 0:
        parser.error("--user-id must be positive")

    output = Path(args.output).expanduser().resolve()
    try:
        output.relative_to(ROOT)
    except ValueError:
        pass
    else:
        print("Từ chối ghi thông tin khôi phục vào thư mục dự án.", file=sys.stderr)
        raise SystemExit(1)
    if output.exists():
        print("File đích đã tồn tại; chọn một đường dẫn mới.", file=sys.stderr)
        raise SystemExit(1)

    token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    expires_at = int(time.time() * 1000) + 24 * 60 * 60 * 1000
    sql = (
        "-- Private one-time password reset. Apply only to the intended D1 database.\n"
        "INSERT INTO password_reset_tokens (token_hash, user_id, expires_at, used_at) "
        f"VALUES ('{token_hash}', {args.user_id}, {expires_at}, NULL);\n"
    )
    created_files: list[Path] = []
    try:
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("x", encoding="utf-8", newline="\n") as sql_file:
            created_files.append(output)
            sql_file.write(sql)
        protect_private_file(output)
        copy_token_to_clipboard(token)
    except (OSError, subprocess.SubprocessError):
        cleanup_failed = False
        for path in reversed(created_files):
            try:
                path.unlink()
            except FileNotFoundError:
                pass
            except OSError:
                cleanup_failed = True
        if cleanup_failed:
            print(
                "Could not remove every temporary reset file. Remove created output files manually.",
                file=sys.stderr,
            )
        print(
            "Could not secure the reset request or copy its token; no database changes were made.",
            file=sys.stderr,
        )
        raise SystemExit(1)
    print("Created the private reset SQL file; the token was copied to the Windows clipboard.")
    print(
        "The token was not printed or written to disk. Disable clipboard history/sync "
        "before use, then clear the clipboard after approved use."
    )


if __name__ == "__main__":
    main()
