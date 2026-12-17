"""One plain-text submission over authenticated SMTP TLS. No retries."""
from email.message import EmailMessage
import imaplib
import re
import json
import os
import smtplib
import ssl
import sys


def submit(data):
    msg = EmailMessage()
    msg['From'] = data['sender']
    msg['To'] = data['recipient']
    msg['Subject'] = data['subject']
    if 'receipt' in data:
        msg['Message-ID'] = message_id(data)
    msg.set_content(data['text'])
    smtp = smtplib.SMTP_SSL(data['host'], data['port'], context=ssl.create_default_context(), timeout=6)
    try:
        smtp.login(data['sender'], os.environ['YUKII_MAIL_PASSWORD'])
        smtp.send_message(msg, from_addr=data['sender'], to_addrs=[data['recipient']])
    finally:
        smtp.close()


def message_id(data):
    key = data['receipt']
    if not re.fullmatch(r'[0-9a-f-]{36}', key):
        raise ValueError()
    return '<' + key + '@' + data['sender'].split('@')[1] + '>'


def lookup(data):
    folder = data['folder']
    if not re.fullmatch(r'[A-Za-z0-9 ./_&+-]{1,128}', folder):
        return False
    with imaplib.IMAP4_SSL(data['host'], data['port'], ssl_context=ssl.create_default_context(), timeout=6) as box:
        box.login(data['sender'], os.environ['YUKII_MAIL_PASSWORD'])
        if box.select('"' + folder + '"', readonly=True)[0] != 'OK':
            return False
        status, rows = box.uid('SEARCH', None, 'HEADER', 'Message-ID', '"' + message_id(data) + '"')
        return bool(status == 'OK' and rows and rows[0])


if __name__ == '__main__':
    try:
        data = json.load(sys.stdin)
        if '--lookup' in sys.argv:
            if not lookup(data):
                sys.exit(1)
        else:
            submit(data)
    except Exception:
        sys.exit(1)
