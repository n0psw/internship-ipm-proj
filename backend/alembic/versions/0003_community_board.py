"""Community board: shared vacancies, saves and reports

Revision ID: 0003
Revises: 0002
"""
from alembic import op
import sqlalchemy as sa

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "board_posts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("company", sa.String(200), nullable=False),
        sa.Column("position", sa.String(200), nullable=False),
        sa.Column("location", sa.String(200)),
        sa.Column("source", sa.String(100)),
        sa.Column("job_url", sa.String(500), nullable=False),
        sa.Column("job_key", sa.String(600), nullable=False),
        sa.Column("deadline", sa.Date()),
        sa.Column("comment", sa.String(500)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_board_posts_id", "board_posts", ["id"])
    op.create_index("ix_board_posts_user_id", "board_posts", ["user_id"])
    op.create_index("ix_board_posts_job_key", "board_posts", ["job_key"], unique=True)

    for table, name in (("board_saves", "uq_board_saves_post_user"), ("board_reports", "uq_board_reports_post_user")):
        op.create_table(
            table,
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("post_id", sa.Integer(), sa.ForeignKey("board_posts.id"), nullable=False),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("post_id", "user_id", name=name),
        )
        op.create_index(f"ix_{table}_post_id", table, ["post_id"])


def downgrade() -> None:
    op.drop_table("board_reports")
    op.drop_table("board_saves")
    op.drop_table("board_posts")
