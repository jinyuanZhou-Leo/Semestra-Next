"""The parts the desktop app downloads (`apps/desktop/pack/packs.py`)."""

import importlib.util
import json
from pathlib import Path

import pytest

PACKS = Path(__file__).parents[3] / "apps/desktop/pack/packs.py"


def test_a_pre_release_is_named_as_its_tag(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The release looks for it by the tag (`manifest.ts`): Python writes it differently."""
    spec = importlib.util.spec_from_file_location("packs", PACKS)
    assert spec
    assert spec.loader
    packs = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(packs)
    api, web, desktop, out = (tmp_path / name for name in ("api", "web", "desktop", "out"))
    for folder in (api / "src/semestra", api / "migrations", web, desktop, out):
        folder.mkdir(parents=True)
    (web / "index.html").touch()
    (desktop / "package.json").write_text(json.dumps({"version": "2.0.0-beta.0"}))
    monkeypatch.setattr(packs, "API", api)
    monkeypatch.setattr(packs, "WEB", web)
    monkeypatch.setattr(packs, "DESKTOP", desktop)
    monkeypatch.setattr(packs.importlib.metadata, "version", lambda _name: "2.0.0b0")

    packs.app(out)

    assert [file.name for file in out.iterdir()] == ["app-2.0.0-beta.0.tar.zst"]
