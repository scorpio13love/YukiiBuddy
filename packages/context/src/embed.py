"""Local BGE CLS embeddings. Input/output use stdin/stdout only."""
import json
from pathlib import Path
import sys

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

root = Path(sys.argv[1])
tokenizer = Tokenizer.from_file(str(root / 'tokenizer.json'))
tokenizer.enable_truncation(max_length=512)
tokenizer.enable_padding()
options = ort.SessionOptions()
options.intra_op_num_threads = 2
model = ort.InferenceSession(str(root / 'model_quantized.onnx'), options,
                             providers=['CPUExecutionProvider'])
fields = {'input_ids': 'ids', 'attention_mask': 'attention_mask',
          'token_type_ids': 'type_ids'}
for line in sys.stdin:
    batch = tokenizer.encode_batch(json.loads(line))
    inputs = {item.name: np.asarray([getattr(seq, fields[item.name]) for seq in batch],
                                    dtype=np.int64) for item in model.get_inputs()}
    cls = model.run(None, inputs)[0][:, 0, :]
    vectors = cls / np.linalg.norm(cls, axis=1, keepdims=True)
    print(json.dumps(vectors.tolist(), allow_nan=False), flush=True)
