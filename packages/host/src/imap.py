"""Read-only IMAP adapter. Credentials arrive via the child environment only."""
import email
from email import policy
from email.utils import getaddresses
import imaplib
import json
import os
import ssl
import sys
import re


def decode_message(raw, trusted):
    message = email.message_from_bytes(raw, policy=policy.default)
    senders = getaddresses(message.get_all('From', []))
    subject = str(message.get('Subject', '')).strip()
    if len(senders) != 1 or senders[0][1].lower() not in trusted:
        return None
    if not re.match(r'^Yukii(?:Buddy)?[：:\s]+', subject, re.I):
        return None
    body = message.get_body(preferencelist=('plain',))
    text = body.get_content() if body else ''
    return (subject + '\n' + str(text))[:3600]


def poll(config, cursor):
    secret = os.environ.get('YUKII_MAIL_PASSWORD')
    if not secret:
        raise ValueError('missing credential')
    client = imaplib.IMAP4_SSL(config['imap_host'], config.get('imap_port', 993), ssl_context=ssl.create_default_context(), timeout=20)
    try:
        client.login(config['mail_user'], secret)
        status, _ = client.select(config.get('mailbox', 'INBOX'), readonly=True)
        if status != 'OK':
            raise ValueError('select failed')
        validity = (client.response('UIDVALIDITY')[1] or [b''])[0].decode()
        if not validity:
            raise ValueError('UIDVALIDITY missing')
        start = int(cursor.get('uid', 0)) + 1 if cursor.get('validity') == validity else 1
        status, result = client.uid('search', None, 'UID', f'{start}:*')
        if status != 'OK':
            raise ValueError('search failed')
        uids = [int(u) for u in (result[0] or b'').split()]
        # New account or UIDVALIDITY change: baseline only, never ingest full mailbox silently.
        if cursor.get('validity') != validity:
            return {'items': [], 'cursor': {'validity': validity, 'uid': max(uids, default=0)}}
        selected = [u for u in uids if u > int(cursor.get('uid', 0))][:20]
        messages = []
        last = int(cursor.get('uid', 0))
        for uid in selected:
            status, parts = client.uid('fetch', str(uid), '(RFC822.SIZE)')
            size = re.search(rb'RFC822.SIZE (\d+)', b''.join(p for p in parts if isinstance(p, bytes)))
            if status != 'OK' or not size:
                raise ValueError('size fetch failed')
            if int(size[1]) > 1000000:
                last = uid
                continue
            status, parts = client.uid('fetch', str(uid), '(BODY.PEEK[])')
            if status != 'OK':
                raise ValueError('fetch failed')
            raw = next((p[1] for p in parts if isinstance(p, tuple)), None)
            if raw is None:
                raise ValueError('missing message body')
            try:
                text = decode_message(raw, config['trusted'])
            except (ValueError, LookupError, email.errors.MessageError):
                text = None
            if text:
                messages.append({'id': f'{validity}:{uid}', 'text': text})
            last = uid
        return {'items': messages, 'cursor': {'validity': validity, 'uid': last}}
    finally:
        try:
            client.logout()
        except Exception:
            pass


if __name__ == '__main__':
    try:
        req = json.loads(sys.stdin.read(100000))
        print(json.dumps(poll(req['config'], req['cursor']), ensure_ascii=False))
    except Exception:
        print('{"error":"IMAP read failed"}')
        sys.exit(1)
