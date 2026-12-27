import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ALLOWED_API_KEYS = {"", "local", "${TDAI_LLM_API_KEY}"}
EXCLUDED_PARTS = {".git", "node_modules", "__pycache__"}
EXCLUDED_NAMES = {".gitignore", ".DS_Store", "Thumbs.db"}


def load_manifest():
    manifest = json.loads((ROOT / "step.plugin.json").read_text(encoding="utf-8"))
    assert re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", manifest["id"])
    assert ROOT.name in {manifest["id"], f"step-{manifest['id']}"}
    assert re.fullmatch(r"\d+\.\d+\.\d+", manifest["version"])
    return manifest


def validate_paths(manifest):
    for key in ("skills", "commands"):
        for relative in manifest.get(key, []):
            path = (ROOT / relative).resolve()
            assert path.is_relative_to(ROOT) and path.is_dir(), relative
    for name, declaration in manifest.get("mcpServers", {}).items():
        assert isinstance(declaration.get("command"), str) and declaration["command"].strip(), name
        assert isinstance(declaration.get("args"), list), name
        cwd = (ROOT / declaration.get("cwd", ".")).resolve()
        assert cwd.is_relative_to(ROOT), name
        for argument in declaration["args"]:
            if argument.startswith((".", "/", "\\")) or "/" in argument:
                path = (cwd / argument).resolve()
                assert path.is_relative_to(ROOT) and path.is_file(), (name, argument)


def validate_entry(manifest):
    entry = manifest.get("entry")
    assert isinstance(entry, str) and entry.strip(), "entry 必须是非空字符串"
    entry_path = Path(entry)
    assert not entry_path.is_absolute(), "entry 必须是相对路径"
    resolved = (ROOT / entry_path).resolve()
    assert resolved.is_relative_to(ROOT) and resolved.is_file(), f"entry 文件不存在或越界: {entry}"


def validate_skill():
    skill = ROOT / "skills" / "tdai-memory" / "SKILL.md"
    text = skill.read_text(encoding="utf-8")
    assert text.startswith("---\n")
    frontmatter = text.split("---", 2)[1]
    assert re.search(r"^name:\s*tdai-memory\s*$", frontmatter, re.MULTILINE)
    assert re.search(r"^description:\s*\S", frontmatter, re.MULTILINE)


def validate_files():
    files = sorted(
        path
        for path in ROOT.rglob("*")
        if path.is_file()
        and not any(part in EXCLUDED_PARTS for part in path.relative_to(ROOT).parts)
        and path.name not in EXCLUDED_NAMES
        and path.suffix != ".pyc"
    )
    assert files
    for path in files:
        assert not path.is_symlink(), path
        assert path.resolve().is_relative_to(ROOT), path
        assert path.stat().st_size < 1024 * 1024, path
        assert not any(part in {".git", "node_modules", ".env"} for part in path.parts), path
        if path.suffix == ".json":
            json.loads(path.read_text(encoding="utf-8"))
    for path in ROOT.rglob("*.json"):
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and "apiKey" in data:
            assert data["apiKey"] in ALLOWED_API_KEYS, path
    return files


def validate_zip(archive_path, files):
    expected = [path.relative_to(ROOT).as_posix() for path in files]
    with zipfile.ZipFile(archive_path) as archive:
        stored = [entry.filename for entry in archive.infolist()]
        assert stored == expected, (stored, expected)
        assert archive.testzip() is None
        assert len(stored) == len({name.casefold() for name in stored})
        for name in stored:
            assert "\\" not in name and not name.startswith("/")
            assert ".." not in Path(name).parts


def main():
    manifest = load_manifest()
    validate_paths(manifest)
    validate_entry(manifest)
    validate_skill()
    files = validate_files()
    if len(sys.argv) > 1:
        validate_zip(Path(sys.argv[1]), files)
    print("PLUGIN STATIC CHECK OK")
    print(f"id: {manifest['id']}")
    print(f"version: {manifest['version']}")
    print(f"files: {len(files)}")
    print(f"bytes: {sum(path.stat().st_size for path in files)}")
    print(f"mcp: {', '.join(manifest.get('mcpServers', {}))}")


if __name__ == "__main__":
    main()
