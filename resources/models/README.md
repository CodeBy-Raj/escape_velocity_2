# Local streaming transcription model

The local provider uses the English 20M streaming Zipformer transducer, quantized
to int8. The four runtime files are included in this directory:

- `encoder-epoch-99-avg-1.int8.onnx`
- `decoder-epoch-99-avg-1.int8.onnx`
- `joiner-epoch-99-avg-1.int8.onnx`
- `tokens.txt`

They are from the Apache-2.0 licensed
[sherpa-onnx streaming Zipformer English model](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-20M-2023-02-17/tree/d42f2d9f7ca24806fb667456a18a9f1b60f70d16).
The app loads these files directly, or from the directory set in `SHERPA_MODEL_DIR`.

Cloud streaming requires `DEEPGRAM_API_KEY`. Set `DEEPGRAM_MODEL=nova-2` to use
Nova-2; Nova-3 is the default.
