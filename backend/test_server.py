import sqlite3
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

import server


class RideFlow(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(server.SCHEMA)

    def call(self, path, data, token=""):
        with self.db:
            return server.api(self.db, path, data, token, "localhost")

    def account(self, netid):
        with patch.object(server, "mail_code") as mail:
            self.call("/send", {"netid":netid})
        code = mail.call_args.args[1]
        with self.assertRaises(server.Problem):
            self.call("/verify", {"netid":netid,"code":code})
        token = self.call("/verify", {"netid":netid,"code":code,"phone":"+19195550100"})["token"]
        with self.assertRaises(server.Problem):
            self.call("/verify", {"netid":netid,"code":code})
        return token

    def test_verification_and_group(self):
        with self.assertRaises(server.Problem):
            self.call("/send", {"netid":"abc@another.edu"})
        host, rider, viewer = (self.account(n) for n in ("blue1","blue2","blue3"))
        hour = (datetime.now(server.ET)+timedelta(hours=1)).strftime("%Y-%m-%dT%H:00")
        ride = dict(slots=[dict(hour=hour,uber=4800,lyft=4600,one=4500)],pickup="East",destination="RDU",seats=1,bags=1,share=True)
        with self.assertRaises(server.Problem):
            self.call("/post", ride)
        self.call("/post", ride, host)
        self.call("/join",dict(ride=1,hour=hour,bags=1),rider)
        with self.assertRaises(server.Problem):
            self.call("/join",dict(ride=1,hour=hour,bags=0),viewer)
        board = self.call("/board",{},rider)[0]
        self.assertEqual((board["bags"],board["available"],board["slots"][hour]["one"]),(2,0,4500))
        self.assertEqual(board["contacts"],[dict(role="Host",phone="+19195550100")])
        self.assertEqual(self.call("/board",{},viewer)[0]["contacts"],[])
        self.assertEqual(self.call("/board",{},host)[0]["contacts"],[])
        self.call("/leave",dict(ride=1),rider)
        self.assertEqual(self.call("/board",{},rider)[0]["contacts"],[])
        self.call("/cancel",dict(ride=1),host)
        self.assertEqual(self.call("/board",{},viewer),[])


if __name__ == "__main__":
    unittest.main()
