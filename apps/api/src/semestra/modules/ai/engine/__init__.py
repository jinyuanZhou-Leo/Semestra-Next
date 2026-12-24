"""The program that runs local search models: llama.cpp's `llama-server` (M06 §8).

- `builds`: which build this machine takes, and fetching it (or finding the one an image has).
- `server`: starting it, asking it for vectors, stopping it.
- `keeper`: a few lines between the API and the server, so that it never outlives the API.

What to embed with it (the models, who uses which) is `ai.local_embedding`'s business.
"""

from semestra.modules.ai.engine.server import Engine, Model

__all__ = ["Engine", "Model"]
