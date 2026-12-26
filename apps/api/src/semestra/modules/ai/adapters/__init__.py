"""How each provider kind is called (M06 §2): `provider.py` calls one, through Pydantic AI's model
layer and the providers' SDKs.

Nothing here imports Pydantic AI or an SDK when the API starts: together they take longer to
import than the rest of the server, and an answer from a model is the only thing that needs them.
`provider.py`, `model.py` and `convert.py` do import Pydantic AI, so import those in the function
that uses them, after `sdk.load` (which imports it off the event loop)."""
