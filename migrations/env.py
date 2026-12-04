from alembic import context
from app.models import Base

# The application supplies the same connection it uses at runtime.
context.configure(
    connection=context.config.attributes["connection"],
    target_metadata=Base.metadata,
    render_as_batch=True,
)
with context.begin_transaction():
    context.run_migrations()
