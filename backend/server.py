"""Ridepool JSON API. Run behind an HTTPS reverse proxy in production."""
import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import sqlite3
import ssl
import time
from contextlib import closing
from datetime import datetime, timezone
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
DB = os.environ.get("RIDE_DB", "rides.sqlite3")
ORIGIN = os.environ.get("SITE_ORIGIN", "http://localhost:8000")
SCHEMA = """
CREATE TABLE IF NOT EXISTS users(netid TEXT PRIMARY KEY, phone TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS codes(netid TEXT PRIMARY KEY, digest TEXT, salt TEXT, expires INTEGER, attempts INTEGER);
CREATE TABLE IF NOT EXISTS sends(netid TEXT, ip TEXT, sent INTEGER);
CREATE INDEX IF NOT EXISTS sends_time ON sends(sent);
CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY, netid TEXT, expires INTEGER);
CREATE TABLE IF NOT EXISTS rides(id INTEGER PRIMARY KEY, host TEXT, pickup TEXT, destination TEXT, seats INTEGER, bags INTEGER, slots TEXT, chosen TEXT, share_phone INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS riders(ride INTEGER, netid TEXT, bags INTEGER, share_phone INTEGER DEFAULT 0, PRIMARY KEY(ride, netid));
"""


class Problem(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def require(ok, message, status=400):
    if not ok:
        raise Problem(message, status)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def mail_code(netid, code):
    message = EmailMessage()
    message["From"] = os.environ["SMTP_FROM"]
    message["To"] = netid + "@duke.edu"
    message["Subject"] = "Your Ridepool verification code"
    message.set_content(f"Your Ridepool code is {code}. It expires in 10 minutes. If you did not request it, ignore this email.")
    with smtplib.SMTP(os.environ["SMTP_HOST"], int(os.getenv("SMTP_PORT", "587")), timeout=12) as smtp:
        smtp.starttls(context=ssl.create_default_context())
        if os.getenv("SMTP_USER"):
            smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
        smtp.send_message(message)


def integer(value, low, high):
    require(type(value) is int and low <= value <= high, "Check the seat, bag, or fare amount.")
    return value


def validate_slots(slots, now):
    require(isinstance(slots, list) and 1 <= len(slots) <= 24, "Choose at least one departure hour.")
    result = {}
    for slot in slots:
        require(isinstance(slot, dict), "Invalid hour.")
        key = slot.get("hour")
        require(isinstance(key, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:00", key), "Invalid hour.")
        try:
            local = datetime.fromisoformat(key).replace(tzinfo=ET)
        except ValueError:
            raise Problem("Invalid date.")
        require(datetime.fromtimestamp(local.timestamp(), ET) == local and local.timestamp() > now, "Choose a future Durham hour.")
        require(key not in result, "Departure hours must be distinct.")
        result[key] = {provider: integer(slot[provider], 1, 999900) if slot.get(provider) is not None else None
                       for provider in ("uber", "lyft", "one")}
    require(len({hour[:10] for hour in result}) == 1, "Choose hours on one date.")
    return result


def api(db, path, data, token, ip):
    now = int(time.time())
    db.execute("BEGIN IMMEDIATE")
    if path in ("/send", "/verify"):
        netid = str(data.get("netid", "")).strip().lower()
        require(re.fullmatch(r"[a-z][a-z0-9]{0,31}", netid), "Enter your Duke NetID without @duke.edu.")
        if path == "/send":
            db.execute("DELETE FROM sends WHERE sent <= ?", (now-3600,))
            recent = db.execute("SELECT count(*) FROM sends WHERE netid=? OR ip=?", (netid, ip)).fetchone()[0]
            require(recent < 20 and not db.execute("SELECT 1 FROM sends WHERE netid=? AND sent>?", (netid, now-60)).fetchone(),
                    "Please wait before requesting another code.", 429)
            code = f"{secrets.randbelow(1000000):06d}"
            salt = secrets.token_hex(16)
            db.execute("INSERT OR REPLACE INTO codes VALUES(?,?,?,?,0)", (netid, digest(salt+code), salt, now+600))
            db.execute("INSERT INTO sends VALUES(?,?,?)", (netid, ip, now))
            db.commit()
            try:
                mail_code(netid, code)
            except (OSError, smtplib.SMTPException, KeyError):
                raise Problem("Email delivery is unavailable. Try again later.", 503)
            return {}
        record = db.execute("SELECT * FROM codes WHERE netid=?", (netid,)).fetchone()
        require(record and record["expires"] > now and record["attempts"] < 5, "Request a fresh verification code.", 401)
        if not hmac.compare_digest(record["digest"], digest(record["salt"] + str(data.get("code", "")))):
            db.execute("UPDATE codes SET attempts=attempts+1 WHERE netid=?", (netid,))
            db.commit()
            raise Problem("That code did not match.", 401)
        existing = db.execute("SELECT 1 FROM users WHERE netid=?", (netid,)).fetchone()
        if not existing:
            phone = re.sub(r"[\s().-]", "", str(data.get("phone", "")))
            if re.fullmatch(r"\d{10}", phone):
                phone = "+1" + phone
            require(re.fullmatch(r"\+[1-9]\d{7,14}", phone), "Enter a phone number with country code.")
            db.execute("INSERT INTO users VALUES(?,?)", (netid, phone))
        db.execute("DELETE FROM codes WHERE netid=?", (netid,))
        db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
        fresh = secrets.token_urlsafe(32)
        db.execute("INSERT INTO sessions VALUES(?,?,?)", (digest(fresh), netid, now+7*86400))
        return {"token": fresh}

    user = db.execute("SELECT netid FROM sessions WHERE digest=? AND expires>?", (digest(token), now)).fetchone()
    require(user, "Verify your Duke email to continue.", 401)
    me = user["netid"]
    current = datetime.fromtimestamp(now, ET).strftime("%Y-%m-%dT%H:%M")
    if path == "/logout":
        db.execute("DELETE FROM sessions WHERE digest=?", (digest(token),))
        return {}
    if path == "/post":
        slots = validate_slots(data.get("slots"), now)
        places = [data.get(k) for k in ("pickup", "destination")]
        require(all(isinstance(p, str) and 1 <= len(p.strip()) <= 70 for p in places), "Enter a pickup and destination.")
        db.execute("INSERT INTO rides(host,pickup,destination,seats,bags,slots,share_phone) VALUES(?,?,?,?,?,?,?)",
                   (me, *(p.strip() for p in places), integer(data.get("seats"),1,5), integer(data.get("bags"),0,10), json.dumps(slots), data.get("share") is True))
        return {}
    if path == "/board":
        result = []
        for r in db.execute("SELECT * FROM rides ORDER BY id DESC"):
            slots = {h:q for h,q in json.loads(r["slots"]).items() if h > current and (not r["chosen"] or h == r["chosen"])}
            if not slots:
                continue
            riders = db.execute("SELECT netid,bags,share_phone FROM riders WHERE ride=?", (r["id"],)).fetchall()
            joined = any(row["netid"] == me for row in riders)
            contacts = []
            if (joined or r["host"] == me) and riders and r["chosen"]:
                departure = datetime.fromisoformat(r["chosen"]).replace(tzinfo=ET).timestamp()
                if 0 < departure-now <= 7200:
                    sharing = [row["netid"] for row in riders if row["share_phone"]]
                    if r["share_phone"]:
                        sharing.append(r["host"])
                    for netid in sharing:
                        if netid != me:
                            phone = db.execute("SELECT phone FROM users WHERE netid=?", (netid,)).fetchone()[0]
                            contacts.append({"role":"Host" if netid == r["host"] else "Rider", "phone":phone})
            result.append(dict(id=r["id"], pickup=r["pickup"], destination=r["destination"], seats=r["seats"],
                               bags=r["bags"]+sum(row["bags"] for row in riders), slots=slots,
                               available=r["seats"]-len(riders), host=r["host"] == me, joined=joined, contacts=contacts))
        return sorted(result, key=lambda ride: min(ride["slots"]))
    r = db.execute("SELECT * FROM rides WHERE id=?", (integer(data.get("ride"),1,2**53),)).fetchone()
    require(r, "This ride is no longer available.", 404)
    if path == "/cancel":
        require(r["host"] == me, "Only the host can cancel.", 403)
        db.execute("DELETE FROM riders WHERE ride=?", (r["id"],))
        db.execute("DELETE FROM rides WHERE id=?", (r["id"],))
    elif path == "/leave":
        db.execute("DELETE FROM riders WHERE ride=? AND netid=?", (r["id"],me))
        db.execute("UPDATE rides SET chosen=NULL WHERE id=? AND NOT EXISTS(SELECT 1 FROM riders WHERE ride=?)", (r["id"],r["id"]))
    elif path == "/join":
        hour = data.get("hour")
        require(isinstance(hour,str) and hour in json.loads(r["slots"]) and hour > current and r["chosen"] in (None,hour), "This hour is unavailable.",409)
        require(r["host"] != me, "You already host this ride.")
        existing = db.execute("SELECT netid FROM riders WHERE ride=?", (r["id"],)).fetchall()
        require(len(existing) < r["seats"] and all(row["netid"] != me for row in existing), "Seat unavailable or already joined.",409)
        db.execute("INSERT INTO riders VALUES(?,?,?,?)", (r["id"],me,integer(data.get("bags"),0,10),data.get("share") is True))
        db.execute("UPDATE rides SET chosen=? WHERE id=?", (hour,r["id"]))
    else:
        raise Problem("Unknown action.",404)
    return {}


class Handler(BaseHTTPRequestHandler):
    def finish_json(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Cache-Control","no-store")
        self.send_header("Access-Control-Allow-Origin", ORIGIN)
        self.send_header("Access-Control-Allow-Headers","Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods","POST, OPTIONS")
        self.send_header("Content-Length",str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.finish_json(200, {})

    def do_POST(self):
        try:
            require(self.headers.get("Origin") in (None,ORIGIN), "Origin unavailable.",403)
            size = int(self.headers.get("Content-Length",0))
            require(0 < size <= 16000, "Invalid request size.",413)
            data = json.loads(self.rfile.read(size))
            require(isinstance(data,dict), "Invalid form.")
            with closing(sqlite3.connect(DB, timeout=10)) as db, db:
                db.row_factory = sqlite3.Row
                result = api(db,self.path,data,self.headers.get("Authorization","").removeprefix("Bearer "),self.client_address[0])
            self.finish_json(200,result)
        except Problem as exc:
            self.finish_json(exc.status, {"error":str(exc)})
        except (ValueError, UnicodeError):
            self.finish_json(400, {"error":"Invalid form."})
        except sqlite3.Error:
            self.finish_json(503, {"error":"Board temporarily unavailable."})


if __name__ == "__main__":
    os.umask(0o077)
    with closing(sqlite3.connect(DB)) as db:
        db.executescript(SCHEMA)
    ThreadingHTTPServer(("127.0.0.1", int(os.getenv("PORT","8765"))), Handler).serve_forever()
