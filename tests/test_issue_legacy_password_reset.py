import hashlib
import importlib.util
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "issue_legacy_password_reset.py"
SPEC = importlib.util.spec_from_file_location("issue_legacy_password_reset", SCRIPT_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("Could not load the password-reset helper for tests.")
RESET_HELPER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RESET_HELPER)


class LegacyPasswordResetHelperTests(unittest.TestCase):
    def run_helper(self, sql_path: Path) -> tuple[StringIO, StringIO]:
        stdout = StringIO()
        stderr = StringIO()
        arguments = [
            "issue_legacy_password_reset.py",
            "--user-id",
            "7",
            "--output",
            str(sql_path),
            "--copy-token-to-clipboard",
        ]
        with patch.object(sys, "argv", arguments):
            with redirect_stdout(stdout), redirect_stderr(stderr):
                RESET_HELPER.main()
        return stdout, stderr

    def test_success_only_writes_hashed_token_to_sql_and_never_prints_token(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            sql_path = Path(temporary_directory) / "reset.sql"
            copied_tokens: list[str] = []
            with patch.object(RESET_HELPER, "protect_private_file"), patch.object(
                RESET_HELPER,
                "copy_token_to_clipboard",
                side_effect=copied_tokens.append,
            ):
                stdout, stderr = self.run_helper(sql_path)

            self.assertEqual(len(copied_tokens), 1)
            token = copied_tokens[0]
            sql = sql_path.read_text(encoding="utf-8")
            self.assertIn(hashlib.sha256(token.encode("utf-8")).hexdigest(), sql)
            self.assertNotIn(token, sql)
            self.assertNotIn(token, stdout.getvalue())
            self.assertNotIn(token, stderr.getvalue())
            self.assertEqual(list(Path(temporary_directory).iterdir()), [sql_path])
            self.assertIn("not printed or written to disk", stdout.getvalue())

    def test_clipboard_transfer_uses_stdin_without_putting_token_in_arguments(self) -> None:
        token = "synthetic-one-time-token"
        with patch.object(RESET_HELPER.os, "name", "nt"), patch.object(
            RESET_HELPER.subprocess,
            "run",
        ) as run:
            RESET_HELPER.copy_token_to_clipboard(token)

        run.assert_called_once_with(
            ["clip.exe"],
            input=token,
            check=True,
            capture_output=True,
            text=True,
        )

    def test_protection_failure_removes_sql_and_does_not_copy_token(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            sql_path = Path(temporary_directory) / "reset.sql"
            stdout = StringIO()
            stderr = StringIO()
            arguments = [
                "issue_legacy_password_reset.py",
                "--user-id",
                "7",
                "--output",
                str(sql_path),
                "--copy-token-to-clipboard",
            ]
            with patch.object(
                sys,
                "argv",
                arguments,
            ), patch.object(
                RESET_HELPER,
                "protect_private_file",
                side_effect=OSError("synthetic ACL failure"),
            ), patch.object(
                RESET_HELPER,
                "copy_token_to_clipboard",
            ) as clipboard_mock, redirect_stdout(stdout), redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as exit_context:
                    RESET_HELPER.main()

            self.assertEqual(exit_context.exception.code, 1)
            self.assertFalse(sql_path.exists())
            clipboard_mock.assert_not_called()
            self.assertNotIn("synthetic ACL failure", stderr.getvalue())
            self.assertNotIn("token", stdout.getvalue().lower())

    def test_clipboard_failure_removes_sql_and_does_not_expose_token(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            sql_path = Path(temporary_directory) / "reset.sql"
            stdout = StringIO()
            stderr = StringIO()
            arguments = [
                "issue_legacy_password_reset.py",
                "--user-id",
                "7",
                "--output",
                str(sql_path),
                "--copy-token-to-clipboard",
            ]
            with patch.object(sys, "argv", arguments), patch.object(
                RESET_HELPER,
                "protect_private_file",
            ), patch.object(
                RESET_HELPER,
                "copy_token_to_clipboard",
                side_effect=OSError("synthetic clipboard failure"),
            ), redirect_stdout(stdout), redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as exit_context:
                    RESET_HELPER.main()

            self.assertEqual(exit_context.exception.code, 1)
            self.assertFalse(sql_path.exists())
            self.assertNotIn("synthetic clipboard failure", stderr.getvalue())
            self.assertNotIn("token", stdout.getvalue().lower())


if __name__ == "__main__":
    unittest.main()
