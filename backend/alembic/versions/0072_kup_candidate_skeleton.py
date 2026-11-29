"""L-08 slice 1: KUP knowledge-update proposal carrier skeleton (Q63/Q64).

Create kup_candidates (proposal table for the two-level approval + reconciliation
/rollback carrier) and seed the KUP-PROPOSE scene route + prompt v0.1. The
generation algorithm (effect data -> which field/weight to change) is not given
in the spec and must not be invented (02 C1.70/C1.88), so the synthetic builder
only transparently passes through caller-supplied candidate structures.

Revision ID: 0072_kup_candidate_skeleton
Revises: 0071_pcp_score_seed
Create Date: 2026-11-29

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.core.model_registry.seeds import (
    KUP_PROPOSE_PROMPT_ID,
    KUP_PROPOSE_PROMPT_TEMPLATE,
    KUP_PROPOSE_PROMPT_VARIABLES,
    KUP_PROPOSE_PROMPT_VERSION,
    SCENE_KUP_PROPOSE,
    SYNTHETIC_MODEL_ID,
)

revision: str = "0072_kup_candidate_skeleton"
down_revision: str | None = "0071_pcp_score_seed"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

json_type = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "kup_candidates",
        sa.Column("candidate_id", sa.String(36), primary_key=True),
        sa.Column("proposal_type", sa.String(16), nullable=False),
        sa.Column("target_type", sa.String(32), nullable=False),
        sa.Column("target_id", sa.String(36), nullable=False),
        sa.Column("tenant_id", sa.String(36), nullable=True),
        sa.Column("product_space_id", sa.String(36), nullable=True),
        sa.Column("proposed_change", json_type, nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("evidence", json_type, nullable=True),
        sa.Column("confidence", sa.Float(), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("approval_level", sa.String(32), nullable=False),
        sa.Column("expected_effect", json_type, nullable=True),
        sa.Column("rollback_point", json_type, nullable=True),
        sa.Column(
            "reconciliation_due_at", sa.DateTime(timezone=True), nullable=True
        ),
        sa.Column("reconciled_outcome", sa.String(16), nullable=True),
        sa.Column("rejected_reason", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(64), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("approved_by", sa.String(64), nullable=True),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("rejected_by", sa.String(64), nullable=True),
        sa.Column("rejected_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reconciled_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_kup_candidates_status", "kup_candidates", ["status"])
    op.create_index(
        "ix_kup_candidates_tenant_id", "kup_candidates", ["tenant_id"]
    )
    op.create_index(
        "ix_kup_candidates_product_space_id",
        "kup_candidates",
        ["product_space_id"],
    )

    ai_scene_routes = sa.table(
        "ai_scene_routes",
        sa.column("scene", sa.String), sa.column("model_id", sa.String),
        sa.column("updated_by", sa.String),
    )
    op.bulk_insert(ai_scene_routes, [{
        "scene": SCENE_KUP_PROPOSE, "model_id": SYNTHETIC_MODEL_ID,
        "updated_by": "_migration_seed",
    }])

    skill_prompts = sa.table(
        "skill_prompts",
        sa.column("skill_id", sa.String), sa.column("current_version", sa.String),
        sa.column("updated_by", sa.String),
    )
    op.bulk_insert(skill_prompts, [{
        "skill_id": SCENE_KUP_PROPOSE, "current_version": KUP_PROPOSE_PROMPT_VERSION,
        "updated_by": "_migration_seed",
    }])

    skill_prompt_versions = sa.table(
        "skill_prompt_versions",
        sa.column("version_id", sa.String), sa.column("skill_id", sa.String),
        sa.column("version", sa.String), sa.column("template", sa.Text),
        sa.column("variables", postgresql.JSONB(astext_type=sa.Text())),
        sa.column("created_by", sa.String),
    )
    op.bulk_insert(skill_prompt_versions, [{
        "version_id": KUP_PROPOSE_PROMPT_ID,
        "skill_id": SCENE_KUP_PROPOSE,
        "version": KUP_PROPOSE_PROMPT_VERSION,
        "template": KUP_PROPOSE_PROMPT_TEMPLATE,
        "variables": KUP_PROPOSE_PROMPT_VARIABLES,
        "created_by": "_migration_seed",
    }])


def downgrade() -> None:
    op.execute(
        f"DELETE FROM skill_prompt_versions WHERE skill_id = '{SCENE_KUP_PROPOSE}'"
    )
    op.execute(f"DELETE FROM skill_prompts WHERE skill_id = '{SCENE_KUP_PROPOSE}'")
    op.execute(f"DELETE FROM ai_scene_routes WHERE scene = '{SCENE_KUP_PROPOSE}'")
    op.drop_index("ix_kup_candidates_product_space_id", table_name="kup_candidates")
    op.drop_index("ix_kup_candidates_tenant_id", table_name="kup_candidates")
    op.drop_index("ix_kup_candidates_status", table_name="kup_candidates")
    op.drop_table("kup_candidates")
