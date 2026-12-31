"""The PaddleOCR engine, in the child process that reads scanned pages (`child.ocr_child`). Which
models there are, who uses which and their download: `modules/ai/local_ocr.py`."""

import io
import threading
from typing import Any

_LOCK = threading.Lock()
_ENGINES: dict[str, Any] = {}


def _engine(model: str) -> Any:
    with _LOCK:
        if model not in _ENGINES:
            # One engine at a time: each holds over a gigabyte once loaded.
            _ENGINES.clear()
            import onnxruntime  # pyright: ignore[reportMissingImports]
            from paddleocr import PaddleOCR  # pyright: ignore[reportMissingImports]

            # Errors only: some models log dozens of "unused initializer" warnings on load.
            onnxruntime.set_default_logger_severity(3)
            _ENGINES[model] = PaddleOCR(
                text_detection_model_name=f"{model}_det",
                text_recognition_model_name=f"{model}_rec",
                use_doc_orientation_classify=False,
                use_doc_unwarping=False,
                use_textline_orientation=False,
                engine="onnxruntime",
                device="cpu",
            )
        return _ENGINES[model]


# A line the engine read: its text, how sure the engine is (0 to 1) and its box in the image's
# pixels (left, top, right, bottom).
Line = tuple[str, float, tuple[float, float, float, float]]


def recognize(model: str, png: bytes) -> list[Line]:
    """The image's lines in the order the engine reads them. Blocking: call it in a worker
    thread."""
    import numpy as np  # pyright: ignore[reportMissingImports]
    from PIL import Image

    # PaddleOCR takes arrays in OpenCV's channel order (BGR).
    image = np.array(Image.open(io.BytesIO(png)).convert("RGB"))[:, :, ::-1]
    engine = _engine(model)
    with _LOCK:  # one page at a time: the engine is not thread-safe and uses every core
        results = list(engine.predict(input=image))
    lines: list[Line] = []
    for result in results:
        texts = list(result.get("rec_texts", []))
        scores = list(result.get("rec_scores", []))
        boxes = [_box(b) for b in result.get("rec_boxes", [])]
        for index, text in enumerate(texts):
            text = str(text).strip()
            if not text:
                continue
            score = float(scores[index]) if index < len(scores) else 1.0
            box = boxes[index] if index < len(boxes) else (0.0, 0.0, 0.0, 0.0)
            lines.append((text, score, box))
    return lines


def _box(raw: Any) -> tuple[float, float, float, float]:
    x0, y0, x1, y1 = (float(v) for v in list(raw)[:4])
    return x0, y0, x1, y1
