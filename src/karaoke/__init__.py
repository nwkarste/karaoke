"""Karaoke: vocal pitch reference extraction (M0) and, later, live scoring."""
from .extract import extract
from .refio import REF_VERSION, Note, Reference

__all__ = ["Reference", "Note", "extract", "REF_VERSION"]
__version__ = "0.1.0"
