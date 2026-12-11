import sqlite3
import unittest
from contextlib import nullcontext
from unittest.mock import Mock, patch

import linkedin_dm as dm


TOUCH = "f3149ac3-6e63-4377-ae40-c4f616296663"
SENDER = "urn:li:fsd_profile:sender_id"
RECIPIENT = "urn:li:fsd_profile:recipient_id"
CONVERSATION = f"urn:li:msg_conversation:({SENDER},fixture)"
MESSAGE = f"urn:li:msg_message:({SENDER},fixture)"
JOB = {"id": TOUCH, "destination": "https://www.linkedin.com/in/recipient/", "body": "Approved message",
       "recipient_urn": RECIPIENT}
ENTRY = {"originToken": TOUCH, "entityUrn": MESSAGE, "sender": {"hostIdentityUrn": SENDER},
         "conversation": {"entityUrn": CONVERSATION}, "body": {"text": JOB["body"]}, "deliveredAt": 1234}
RECEIPT = {**ENTRY, "conversationUrn": CONVERSATION, "senderUrn": "urn:li:msg_messagingParticipant:" + SENDER}


class CampaignLinkedInTest(unittest.TestCase):
    def setUp(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        with patch.object(dm.sqlite3, "connect", return_value=db):
            self.journal = dm.open_journal()
        self.linkedin = Mock(mailbox=SENDER)
        self.linkedin.recipient.return_value = RECIPIENT
        self.linkedin.conversations.return_value = []
        self.linkedin.messages.return_value = [ENTRY]
        self.linkedin.send.return_value = RECEIPT
        patcher = patch.object(dm, "campaign", return_value={"claimed": True, "verified": True, "recorded": True, "saved": True})
        self.campaign = patcher.start()
        self.addCleanup(patcher.stop)

    def test_reports_delivery_only_after_matching_history(self):
        dm.deliver(self.linkedin, self.journal, JOB)
        self.linkedin.send.assert_called_once_with(TOUCH, RECIPIENT, JOB["body"])
        self.linkedin.recipient.assert_not_called()
        self.assertEqual([call.args[0] for call in self.campaign.call_args_list], ["claim", "verify", "sent"])
        attempt = self.journal.execute("select * from send_attempt").fetchone()
        self.assertEqual((attempt["conversation"], attempt["message"]), (CONVERSATION, MESSAGE))

    def test_new_message_payload_preserves_approved_text_and_recipient(self):
        linkedin = dm.LinkedIn.__new__(dm.LinkedIn)
        linkedin.mailbox = SENDER
        linkedin.request = Mock(return_value={"value": RECEIPT})
        draft = "Olá!\n\nConfirmando o teste."
        self.assertEqual(linkedin.send(TOUCH, RECIPIENT, draft), RECEIPT)
        path, body = linkedin.request.call_args.args
        self.assertEqual(path, dm.SEND)
        self.assertEqual(body["hostRecipientUrns"], [RECIPIENT])
        self.assertEqual(body["mailboxUrn"], SENDER)
        self.assertEqual(body["message"], {"body": {"text": draft, "attributes": []},
                                          "originToken": TOUCH, "renderContentUnions": []})
        self.assertNotIn("conversationUrn", body)

    def test_does_not_retry_after_transport_error_and_reconciles_by_origin(self):
        self.linkedin.send.side_effect = TimeoutError
        with self.assertRaises(TimeoutError):
            dm.deliver(self.linkedin, self.journal, JOB)
        dm.deliver(self.linkedin, self.journal, JOB)
        self.linkedin.send.assert_called_once()
        self.linkedin.conversations.return_value = [CONVERSATION]
        dm.monitor(self.linkedin, self.journal, {**JOB, "verify_body": JOB["body"]})
        self.assertEqual(self.campaign.call_args.args[0], "sent")

    def test_existing_conversation_skips_first_message(self):
        self.linkedin.conversations.return_value = [CONVERSATION]
        dm.deliver(self.linkedin, self.journal, JOB)
        self.linkedin.send.assert_not_called()
        self.assertEqual(self.campaign.call_args.args[0], "skip")

    def test_recipient_timeout_defers_without_claiming_or_sending(self):
        self.linkedin.recipient.side_effect = dm.BrowserTimeout("Profile verification timed out")
        dm.deliver(self.linkedin, self.journal, {**JOB, "recipient_urn": None})
        self.campaign.assert_called_once_with("defer", {"id": TOUCH, "url": JOB["destination"]})
        self.linkedin.conversations.assert_not_called()
        self.linkedin.send.assert_not_called()
        self.assertIsNone(self.journal.execute("select * from send_attempt").fetchone())

    def test_browser_lookup_saves_identity_before_claim(self):
        dm.deliver(self.linkedin, self.journal, {**JOB, "recipient_urn": None})
        self.assertEqual([call.args[0] for call in self.campaign.call_args_list], ["recipient", "claim", "verify", "sent"])
        self.assertEqual(self.campaign.call_args_list[0].args[1]["recipient_urn"], RECIPIENT)

    def test_worker_runs_without_browser_with_saved_recipient_and_session(self):
        self.campaign.side_effect = lambda action, data=None: {
            "queue": [JOB], "monitor": [], "claim": {"claimed": True},
            "verify": {"verified": True}, "sent": {"recorded": True},
        }[action]
        with patch.object(dm, "open_journal", return_value=self.journal), \
             patch.object(dm, "direct_session", return_value=nullcontext(self.linkedin)), \
             patch.object(dm, "browser") as browser:
            dm.run()
        browser.assert_not_called()
        self.linkedin.recipient.assert_not_called()
        self.linkedin.send.assert_called_once_with(TOUCH, RECIPIENT, JOB["body"])

    def test_worker_uses_browser_to_refresh_missing_session(self):
        self.campaign.side_effect = lambda action, data=None: {
            "queue": [JOB], "monitor": [], "claim": {"claimed": True},
            "verify": {"verified": True}, "sent": {"recorded": True},
        }[action]
        with patch.object(dm, "open_journal", return_value=self.journal), \
             patch.object(dm, "direct_session", return_value=nullcontext(None)), \
             patch.object(dm, "browser", return_value=nullcontext(object())) as browser, \
             patch.object(dm, "LinkedIn", return_value=self.linkedin), \
             patch.object(dm, "save_session") as save:
            dm.run()
        browser.assert_called_once_with(load_extension=False)
        save.assert_called_once_with(self.linkedin)
        self.linkedin.recipient.assert_not_called()

    def test_reply_requires_the_expected_sender_and_conversation(self):
        dm.deliver(self.linkedin, self.journal, JOB)
        reply = {**ENTRY, "sender": {"hostIdentityUrn": RECIPIENT}, "entityUrn": "urn:li:msg_message:reply",
                 "body": {"text": "Received"}, "deliveredAt": 1235}
        self.linkedin.messages.return_value = [ENTRY, reply, {**reply, "sender": {"hostIdentityUrn": SENDER}}]
        dm.monitor(self.linkedin, self.journal, {**JOB, "provider_id": MESSAGE})
        self.assertEqual(self.campaign.call_args.args[0], "replies")
        self.assertEqual(self.campaign.call_args.args[1]["messages"], [{"id": reply["entityUrn"], "body": "Received"}])


if __name__ == "__main__":
    unittest.main()
