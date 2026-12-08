"""Build the ddddocr model the CAPTCHA recognizer runs from an installed ddddocr 1.6.1.

Usage: python build-common-alnum.py OUTPUT_DIRECTORY

Writes common-alnum-fp16.onnx and common-alnum.charset.json. The model is
ddddocr's common.onnx with its classifier head cut to the blank and the 62
ASCII letters and digits, and its weights stored as float16 that the session
casts back to float32 when it loads.
"""
import hashlib
import importlib.metadata
import importlib.util
import json
import os
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

DDDDOCR_VERSION = "1.6.1"
SOURCE_MODEL_SHA256 = "33b5cd351ee94e73a6bf8fa18c415ed8b819b3ffd342e267c30d8ad8334e34e8"
SOURCE_CHARSET_SHA256 = "11b671485343fdae79ae8cf90889dc5a6e9bc1a8c4baa69a2f2ae0dd61fea6f9"
MODEL_FILE = "common-alnum-fp16.onnx"
CHARSET_FILE = "common-alnum.charset.json"
FP16_MIN_ELEMENTS = 1024


def require_sha256(data, expected, what):
    actual = hashlib.sha256(data).hexdigest()
    if actual != expected:
        sys.exit(f"{what} has SHA-256 {actual}, not the expected {expected}.")


def read_sources():
    """ddddocr's common.onnx and CHARSET_BETA, the charset its output classes index."""
    version = importlib.metadata.version("ddddocr")
    if version != DDDDOCR_VERSION:
        sys.exit(f"ddddocr {version} is installed; this build needs ddddocr {DDDDOCR_VERSION}.")
    package = os.path.dirname(importlib.util.find_spec("ddddocr").origin)
    # Importing the ddddocr package would also load onnxruntime and OpenCV, which this build does not use.
    spec = importlib.util.spec_from_file_location("ddddocr_charsets", os.path.join(package, "charsets.py"))
    charsets = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(charsets)
    charset = charsets.CHARSET_BETA
    require_sha256(json.dumps(charset, ensure_ascii=False).encode("utf-8"), SOURCE_CHARSET_SHA256, "CHARSET_BETA")
    with open(os.path.join(package, "common.onnx"), "rb") as source:
        model_bytes = source.read()
    require_sha256(model_bytes, SOURCE_MODEL_SHA256, "common.onnx")
    return onnx.load_model_from_string(model_bytes), charset


def kept_classes(charset):
    """The blank and each single ASCII letter or digit, the only classes the digits and alphanumeric answers read."""
    return [index for index, entry in enumerate(charset)
            if index == 0 or (len(entry) == 1 and entry.isascii() and entry.isalnum())]


def prune_head(model, keep, classes):
    """Cut the classifier Gemm's weight rows and bias to the kept output classes."""
    initializers = {tensor.name: tensor for tensor in model.graph.initializer}
    (gemm,) = [node for node in model.graph.node if node.op_type == "Gemm"]
    if {a.name: helper.get_attribute_value(a) for a in gemm.attribute}.get("transB") != 1:
        sys.exit("The classifier Gemm must store its weight as [classes, features].")
    for name in gemm.input[1:]:
        array = numpy_helper.to_array(initializers[name])
        if array.shape[0] != classes:
            sys.exit(f"Gemm input {name} has {array.shape[0]} rows, not one per charset class.")
        model.graph.initializer.remove(initializers[name])
        model.graph.initializer.append(numpy_helper.from_array(array[keep], name))


def store_weights_as_fp16(model):
    """Store each large float initializer as float16 behind a Cast, so inference still runs in float32."""
    graph = model.graph
    initializers, casts = [], []
    for tensor in list(graph.initializer):
        array = numpy_helper.to_array(tensor)
        if tensor.data_type != TensorProto.FLOAT or array.size < FP16_MIN_ELEMENTS:
            initializers.append(tensor)
            continue
        half = numpy_helper.from_array(array.astype(np.float16), tensor.name + "_fp16")
        initializers.append(half)
        casts.append(helper.make_node("Cast", [half.name], [tensor.name], to=TensorProto.FLOAT, name=tensor.name + "_cast"))
    del graph.initializer[:]
    graph.initializer.extend(initializers)
    nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(casts + nodes)


def main(output_directory):
    model, charset = read_sources()
    keep = kept_classes(charset)
    prune_head(model, keep, len(charset))
    store_weights_as_fp16(model)
    model_path = os.path.join(output_directory, MODEL_FILE)
    charset_path = os.path.join(output_directory, CHARSET_FILE)
    onnx.save(model, model_path)
    onnx.checker.check_model(model_path)
    with open(charset_path, "w", encoding="utf-8") as output:
        output.write(json.dumps([charset[index] for index in keep], ensure_ascii=False))
    for path in (model_path, charset_path):
        with open(path, "rb") as written:
            print(f"{hashlib.sha256(written.read()).hexdigest()}  {os.path.basename(path)}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
