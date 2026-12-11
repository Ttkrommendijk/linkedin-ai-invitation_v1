import os
import unittest
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

import linkedin_dm as dm
import linkedin_recovery as recovery
import linkedin_refresh as refresh


class RecoveryTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name)
        for name, path in {"HOLD": self.path / "hold", "CREDENTIAL_FILE": self.path / "encrypted"}.items():
            patcher = patch.object(recovery, name, path)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.credentials = {"username": "test@example.invalid", "password": "dummy", "mailbox": "expected"}
        (self.path / recovery.CREDENTIAL_NAME).write_text(
            '{"username":"test@example.invalid","password":"dummy","mailbox":"expected"}', encoding="utf-8")

    def test_only_confirmed_linkedin_login_or_checkpoint_starts_recovery(self):
        self.assertEqual(recovery.interruption(recovery.ORIGIN + "/login"), "sign-in")
        self.assertEqual(recovery.interruption(recovery.ORIGIN + "/checkpoint/challenge/"), "verification")
        self.assertIsNone(recovery.interruption("https://example.invalid/login"))
        self.assertIsNone(recovery.interruption(recovery.ORIGIN + "/in/test/"))
        with patch.object(recovery.subprocess, "run") as run:
            recovery.request_recovery("sign-in")
            run.assert_not_called()
            recovery.CREDENTIAL_FILE.touch()
            recovery.request_recovery("sign-in")
            recovery.request_recovery("sign-in")
            run.assert_called_once()
        self.assertTrue(recovery.held())

    def test_active_hold_does_not_claim_or_dispatch_work(self):
        recovery.CREDENTIAL_FILE.touch()
        recovery.HOLD.write_text("handled", encoding="ascii")
        with patch.object(dm, "campaign") as campaign, patch.object(refresh, "api") as profile_api:
            dm.run()
            refresh.run()
        campaign.assert_not_called()
        profile_api.assert_not_called()

    def test_different_form_destination_never_receives_credentials(self):
        page = Mock(url=recovery.ORIGIN + "/login")
        form = page.locator.return_value.filter.return_value
        form.count.return_value = 1
        field = form.locator.return_value
        field.evaluate.return_value = {"action": "https://example.invalid/submit", "method": "post"}
        self.assertFalse(recovery.sign_in(page, self.credentials))
        field.fill.assert_not_called()
        field.click.assert_not_called()

    def test_normal_form_submits_once_and_stops_at_verification(self):
        page = Mock(url=recovery.ORIGIN + "/login")
        page.locator.return_value.count.return_value = 1
        form = page.locator.return_value.filter.return_value
        form.count.return_value = 1
        field = form.locator.return_value
        field.count.return_value = 1
        field.evaluate.return_value = {"action": recovery.ORIGIN + "/checkpoint/lg/login-submit", "method": "post"}
        field.click.side_effect = lambda **_: setattr(page, "url", recovery.ORIGIN + "/checkpoint/challenge/")
        self.assertFalse(recovery.sign_in(page, self.credentials))
        field.click.assert_called_once()

    def test_checkpoint_does_not_launch_browser_and_alerts_once(self):
        recovery.CREDENTIAL_FILE.touch()
        recovery.HOLD.write_text("verification", encoding="ascii")
        with patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": str(self.path)}), \
             patch.object(refresh, "browser") as browser, patch.object(recovery, "needs_attention") as alert:
            recovery.recover()
            recovery.recover()
        browser.assert_not_called()
        alert.assert_called_once_with(self.credentials)
        self.assertTrue(recovery.held())

    def test_recovery_clears_hold_only_after_expected_account_survives_restart(self):
        recovery.CREDENTIAL_FILE.touch()
        recovery.HOLD.write_text("sign-in", encoding="ascii")
        context = Mock(pages=[])
        authenticated = Mock(mailbox="expected")
        with patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": str(self.path)}), \
             patch.object(refresh, "browser", side_effect=[nullcontext(context), nullcontext(context)]) as browser, \
             patch.object(dm, "LinkedIn", return_value=authenticated), patch.object(dm, "save_session") as save, \
             patch.object(recovery, "sign_in", return_value=True) as sign_in:
            recovery.recover()
        self.assertEqual(browser.call_count, 2)
        sign_in.assert_called_once()
        save.assert_called_once_with(authenticated)
        self.assertFalse(recovery.held())

    def test_unexpected_account_leaves_hold_in_place(self):
        recovery.CREDENTIAL_FILE.touch()
        recovery.HOLD.write_text("sign-in", encoding="ascii")
        with patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": str(self.path)}), \
             patch.object(refresh, "browser", return_value=nullcontext(Mock(pages=[]))), \
             patch.object(dm, "LinkedIn", return_value=Mock(mailbox="different")), \
             patch.object(dm, "save_session") as save, patch.object(recovery, "sign_in", return_value=True), \
             patch.object(recovery, "needs_attention") as alert:
            recovery.recover()
        save.assert_not_called()
        alert.assert_called_once()
        self.assertTrue(recovery.held())

    def test_enrollment_uses_previously_verified_account_during_logout(self):
        mailbox = "urn:li:fsd_profile:expected_mailbox"
        with patch.object(recovery.sys.stdin, "isatty", return_value=True), \
             patch.object(dm, "read_saved_session", return_value={"mailbox": mailbox}), \
             patch.object(refresh, "browser") as browser, \
             patch.object(recovery.getpass, "getpass", side_effect=["dummy", "dummy-only", ""]), \
             patch.object(recovery.subprocess, "run", return_value=Mock(stdout=b"encrypted fixture")) as encrypt:
            recovery.configure()
        browser.assert_not_called()
        self.assertIn(mailbox.encode(), encrypt.call_args.kwargs["input"])
        self.assertEqual(recovery.CREDENTIAL_FILE.read_bytes(), b"encrypted fixture")


if __name__ == "__main__":
    unittest.main()
