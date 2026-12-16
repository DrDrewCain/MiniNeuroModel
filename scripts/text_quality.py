"""Detect common failures when compressed or binary data is mistaken for text."""
from pathlib import Path


def validate_text(text: str, path: Path) -> None:
    """Reject binary payloads that have already been lossily decoded as UTF-8."""
    if ("\x00" in text or text.count("\ufffd") > max(2, len(text) // 100)
            or any(ord(char) < 32 and char not in "\r\n\t\f" for char in text)):
        raise ValueError(f"Corrupt or binary text in {path.name}")
