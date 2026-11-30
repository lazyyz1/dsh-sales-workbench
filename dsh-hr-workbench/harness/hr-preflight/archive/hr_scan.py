"""Bounded local text extraction for photographed documents and scanned PDFs."""

from contextlib import closing
from datetime import date
from io import BytesIO
from threading import Lock
import re
import unicodedata

from fastapi import HTTPException


MAX_PIXELS = 20_000_000
MAX_PAGES = 5
REGISTRATION_FIELDS = {
    "姓名": "name", "中文姓名": "name", "工号": "number", "员工编号": "number",
    "部门": "department", "所在部门": "department", "部门全路径": "department",
    "岗位": "job", "职位": "job", "入职岗位": "job", "职务": "job", "入职日期": "hire_date",
}
INVOICE_FIELDS = {
    "发票号码": "invoice", "发票号": "invoice", "金额": "amount", "价税合计": "amount",
    "开票日期": "occurred_on", "日期": "occurred_on", "销售方": "seller", "开票方": "seller",
}


def extract_fields(lines: list[tuple[str, float]], labels: dict[str, str]) -> dict:
    """Omit ambiguous values and mark OCR-only fields that deserve a second look."""
    fields, scores, conflicted = {}, {}, set()
    for index, (raw, score) in enumerate(lines):
        label, _, value = unicodedata.normalize("NFKC", raw).strip().partition(":")
        key = labels.get(label.replace(" ", ""))
        if key is None:
            continue
        if not value.strip() and index + 1 < len(lines):
            next_text, next_score = lines[index + 1]
            next_text = unicodedata.normalize("NFKC", next_text).strip()
            if ":" not in next_text and next_text not in labels:
                value, score = next_text, min(score, next_score)
        value = value.strip()
        if not value or len(value) > 120:
            continue
        if key in {"hire_date", "occurred_on"}:
            parts = re.fullmatch(r"(\d{4})[-/年]\s*(\d{1,2})[-/月]\s*(\d{1,2})日?", value)
            if not parts:
                continue
            try:
                value = date(*(int(part) for part in parts.groups())).isoformat()
            except ValueError:
                continue
        if key == "amount":
            amount = re.fullmatch(r"(?:[￥¥]\s*)?([0-9,]{1,13}(?:\.[0-9]{1,2})?)(?:\s*元)?", value)
            if not amount:
                continue
            value = amount[1].replace(",", "")
        previous = fields.get(key)
        if previous is not None and previous != value:
            conflicted.add(key)
        fields[key] = value
        scores[key] = max(scores.get(key, 0.0), score)
    return {"fields": {key: value for key, value in fields.items() if key not in conflicted},
            "uncertain": sorted(conflicted | {key for key, score in scores.items() if score < 0.9})}


class DocumentReader:
    """Own one local OCR engine per mounted workbench; no remote requests."""

    def __init__(self):
        self.engine = None
        self.lock = Lock()

    def read(self, data: bytes, extension: str, labels: dict[str, str]) -> dict:
        """Return extracted fields and source, rasterizing pages without labelled text."""
        with self.lock:
            if extension == "pdf":
                return self._pdf(data, labels)
            try:
                from PIL import Image, ImageOps, UnidentifiedImageError
            except ImportError as error:
                raise HTTPException(503, "请安装本机 OCR 依赖后重试") from error
            try:
                with Image.open(BytesIO(data)) as image:
                    if image.width * image.height > MAX_PIXELS:
                        raise HTTPException(422, "照片像素过多，请缩小后重试")
                    normalized = ImageOps.exif_transpose(image).convert("RGB")
                    lines = self._ocr(normalized)
            except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as error:
                raise HTTPException(422, "无法读取照片，请检查文件或重新拍摄") from error
        return {**extract_fields(lines, labels), "method": "ocr"}

    def _ocr(self, image) -> list[tuple[str, float]]:
        try:
            import numpy
            from rapidocr_onnxruntime import RapidOCR
        except (ImportError, OSError) as error:
            raise HTTPException(503, "请安装本机 OCR 依赖后重试") from error
        if self.engine is None:
            self.engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
        bgr = numpy.ascontiguousarray(numpy.asarray(image.convert("RGB"))[:, :, ::-1])
        try:
            result, _ = self.engine(bgr)
        except (ValueError, RuntimeError) as error:
            raise HTTPException(422, "识别未完成，请使用清晰正向的图片重试") from error
        return [(line, float(score)) for _, line, score in (result or [])][:1000]

    def _pdf(self, data: bytes, labels: dict[str, str]) -> dict:
        try:
            from pypdfium2 import PdfDocument, PdfiumError
        except ImportError as error:
            raise HTTPException(503, "请安装本机 PDF 处理依赖后重试") from error
        lines, used_ocr = [], False
        try:
            with closing(PdfDocument(data)) as document:
                if not 1 <= len(document) <= MAX_PAGES:
                    raise HTTPException(422, "每次识别最多支持 5 页 PDF")
                for page in document:
                    try:
                        text_page = page.get_textpage()
                        try:
                            page_lines = [(line, 1.0) for line in text_page.get_text_bounded().splitlines()[:1000]]
                        finally:
                            text_page.close()
                        if not extract_fields(page_lines, labels)["fields"]:
                            width, height = page.get_size()
                            if width <= 0 or height <= 0 or width * height * 4 > MAX_PIXELS:
                                raise HTTPException(422, "PDF 页面过大，请缩小后重试")
                            bitmap = page.render(scale=2)
                            try:
                                page_lines = self._ocr(bitmap.to_pil())
                            finally:
                                bitmap.close()
                            used_ocr = True
                        lines.extend(page_lines)
                    finally:
                        page.close()
        except (PdfiumError, ValueError, OverflowError) as error:
            raise HTTPException(422, "无法读取 PDF，请检查文件或重新扫描") from error
        return {**extract_fields(lines, labels), "method": "ocr" if used_ocr else "text"}
