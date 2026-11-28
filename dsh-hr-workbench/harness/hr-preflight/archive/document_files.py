"""File formats accepted by the local archive and template uploads."""

from io import BytesIO
from pathlib import PurePath
from zipfile import BadZipFile, ZipFile

from fastapi import HTTPException, UploadFile


FILE_TYPES = {
    "docx": ("Word", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "word/document.xml"),
    "xlsx": ("Excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xl/workbook.xml"),
    "pdf": ("PDF", "application/pdf", b"%PDF-"),
    "png": ("PNG", "image/png", b"\x89PNG\r\n\x1a\n"),
    "jpg": ("JPG", "image/jpeg", b"\xff\xd8\xff"),
    "jpeg": ("JPEG", "image/jpeg", b"\xff\xd8\xff"),
}


def matches_type(contents: bytes, extension: str) -> bool:
    """Check the file signature or required package entries."""
    signature = FILE_TYPES[extension][2]
    if isinstance(signature, bytes):
        return contents.startswith(signature)
    try:
        with ZipFile(BytesIO(contents)) as archive:
            return {"[Content_Types].xml", signature}.issubset(archive.namelist())
    except BadZipFile:
        return False


def read_upload(file: UploadFile, max_bytes: int, *, pdf_only: bool = False) -> tuple[str, str, bytes]:
    """Return the validated basename, extension and original bytes of a bounded upload."""
    name = PurePath((file.filename or "").replace("\\", "/")).name.strip()
    extension = PurePath(name).suffix.lower().lstrip('.')
    contents = file.file.read(max_bytes + 1)
    if len(contents) > max_bytes:
        raise HTTPException(413, "文件最大支持 10 MB")
    if extension not in FILE_TYPES or (pdf_only and extension != "pdf"):
        raise HTTPException(415, "仅支持 PDF 文件" if pdf_only else "该文件类型不支持，请选择 PDF、DOCX、XLSX、PNG 或 JPEG")
    if not contents:
        raise HTTPException(422, "文件为空，请选择包含内容的文件")
    if not matches_type(contents, extension):
        raise HTTPException(415, "文件内容与扩展名不符或文件已损坏，请用原软件另存后重试")
    if len(name) > 150 or any(ord(char) < 32 for char in name):
        raise HTTPException(422, "请缩短文件名或移除控制字符")
    return name, extension, contents


def file_label(mime_type: str) -> str:
    """Describe the stored MIME type without using an untrusted filename."""
    return next((label for label, mime, _ in FILE_TYPES.values() if mime == mime_type), "附件")


def image_preview_pdf(contents: bytes) -> bytes:
    """Fit one authorized image onto an A4 PDF page without cropping or upscaling."""
    from PIL import Image, ImageOps

    try:
        with Image.open(BytesIO(contents), formats=("PNG", "JPEG", "GIF", "WEBP")) as source:
            if source.width * source.height > 25_000_000:
                raise HTTPException(422, "图片尺寸过大，请下载原件查看")
            image = ImageOps.exif_transpose(source)
            width, height = (2339, 1654) if image.width > image.height else (1654, 2339)
            image.thumbnail((width - 160, height - 160), Image.Resampling.LANCZOS)
            image = image.convert("RGBA")
            page = Image.new("RGB", (width, height), "white")
            page.paste(image, ((width - image.width) // 2, (height - image.height) // 2), image)
            output = BytesIO()
            page.save(output, format="PDF", resolution=200)
            return output.getvalue()
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        raise HTTPException(422, "图片无法预览，请检查或下载原件") from error
