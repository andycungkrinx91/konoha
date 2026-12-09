"""
Validation modules for Word document processing.
"""

from pathlib import Path

from .base import BaseSchemaValidator
from .docx import DOCXSchemaValidator
from .pptx import PPTXSchemaValidator
from .redlining import RedliningValidator

_SHARED_SCHEMAS = (
    Path(__file__).resolve().parents[4]
    / "docx-assets"
    / "scripts"
    / "office"
    / "schemas"
)
_orig_init = BaseSchemaValidator.__init__


def _init_with_shared_schemas(self, unpacked_dir, original_file=None, verbose=False):
    _orig_init(self, unpacked_dir, original_file=original_file, verbose=verbose)
    if not self.schemas_dir.is_dir() and _SHARED_SCHEMAS.is_dir():
        self.schemas_dir = _SHARED_SCHEMAS


if getattr(_orig_init, "__name__", "") != "_init_with_shared_schemas":
    BaseSchemaValidator.__init__ = _init_with_shared_schemas

__all__ = [
    "BaseSchemaValidator",
    "DOCXSchemaValidator",
    "PPTXSchemaValidator",
    "RedliningValidator",
]
