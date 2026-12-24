"""ai: the local models that are gone are replaced where someone picked them

Local search runs on llama.cpp with two models. bge-m3 becomes the more accurate of them, which
is what it was picked for, and a model added from Hugging Face the standard one. Files are
embedded again with the new model on the next search. The OCR models that others of the same
speed read better than are replaced by those.

Revision ID: 0124
Revises: 0123
Create Date: 2026-12-24 08:00:00

"""

from collections.abc import Sequence

from alembic import op

revision: str = "0124"
down_revision: str | Sequence[str] | None = "0123"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """UPDATE ai_model_assignments SET model = CASE model
             WHEN 'bge-m3' THEN 'qwen3-embedding-0.6b' ELSE 'multilingual-e5-small' END
           WHERE purpose = 'embedding' AND provider_id IS NULL AND model IS NOT NULL
             AND model NOT IN ('multilingual-e5-small', 'qwen3-embedding-0.6b')"""
    )
    op.execute(
        """UPDATE ai_model_assignments SET model = CASE model
             WHEN 'PP-OCRv5_server' THEN 'PP-OCRv6_medium' ELSE 'PP-OCRv6_small' END
           WHERE purpose = 'ocr' AND provider_id IS NULL
             AND model IN ('PP-OCRv6_tiny', 'PP-OCRv5_mobile', 'PP-OCRv5_server')"""
    )


def downgrade() -> None:
    pass  # versions before it know these models too
