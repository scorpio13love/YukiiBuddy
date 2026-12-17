"""Count text chat requests locally. Never open a network connection or log input."""
import hashlib
import json
from pathlib import Path
import sys

from tokenizers import Tokenizer


def verified(name, expected):
    data = (Path(sys.argv[1]) / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("Invalid tokenizer asset")
    return data


# Use exactly the bytes verified, even if an installation is replaced concurrently.
template = verified('encoding.py', '13231c592e958fb39e2af6001dae69d90e7a36b265702b9b390236fb387599e2')
encoder = {'__name__': 'deepseek_v41'}
exec(compile(template, 'deepseek_v41', 'exec'), encoder)
tokenizer = Tokenizer.from_buffer(verified('tokenizer.json', 'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b'))


def count(messages):
    prompt = encoder['encode_messages'](messages, 'chat')
    return len(tokenizer.encode(prompt, add_special_tokens=False).ids)


for line in sys.stdin:
    messages, tools = json.loads(line)
    plain = count(messages)
    total = plain
    if tools:
        if messages[0]['role'] != 'system':
            messages.insert(0, {'role': 'system', 'content': ''})
        messages[0]['tools'] = tools
        total = count(messages)
    print(json.dumps([total, total - plain]), flush=True)
