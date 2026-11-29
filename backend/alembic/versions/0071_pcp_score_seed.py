"""L-05 slice C: seed ai_scene_routes PCP-SCORE -> synthetic model and PCP-SCORE
prompt v0.1 (segment 8 weekly recalc candidate generation). Data-only migration,
no schema change.

Revision ID: 0071_pcp_score_seed
Revises: 0070_case_evidence_dim_merge_v05
Create Date: 2026-11-29

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.core.model_registry.seeds import (
    PCP_SCORE_PROMPT_ID,
    PCP_SCORE_PROMPT_TEMPLATE,
    PCP_SCORE_PROMPT_VARIABLES,
    PCP_SCORE_PROMPT_VERSION,
    SCENE_PCP_SCORE,
    SYNTHETIC_MODEL_ID,
)

revision: str = "0071_pcp_score_seed"
down_revision: str | None = "0070_case_evidence_dim_merge_v05"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    ai_scene_routes = sa.table(
        "ai_scene_routes",
        sa.column("scene", sa.String), sa.column("model_id", sa.String),
        sa.column("updated_by", sa.String),
    )
    op.bulk_insert(ai_scene_routes, [{
        "scene": SCENE_PCP_SCORE, "model_id": SYNTHETIC_MODEL_ID,
        "updated_by": "_migration_seed",
    }])

    skill_prompts = sa.table(
        "skill_prompts",
        sa.column("skill_id", sa.String), sa.column("current_version", sa.String),
        sa.column("updated_by", sa.String),
    )
    op.bulk_insert(skill_prompts, [{
        "skill_id": SCENE_PCP_SCORE, "current_version": PCP_SCORE_PROMPT_VERSION,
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
        "version_id": PCP_SCORE_PROMPT_ID,
        "skill_id": SCENE_PCP_SCORE,
        "version": PCP_SCORE_PROMPT_VERSION,
        "template": PCP_SCORE_PROMPT_TEMPLATE,
        "variables": PCP_SCORE_PROMPT_VARIABLES,
        "created_by": "_migration_seed",
    }])


def downgrade() -> None:
    op.execute(
        f"DELETE FROM skill_prompt_versions WHERE skill_id = '{SCENE_PCP_SCORE}'"
    )
    op.execute(f"DELETE FROM skill_prompts WHERE skill_id = '{SCENE_PCP_SCORE}'")
    op.execute(f"DELETE FROM ai_scene_routes WHERE scene = '{SCENE_PCP_SCORE}'")
