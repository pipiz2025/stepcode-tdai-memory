import json
import pathlib
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
EXCLUDED_PARTS = {".git", "node_modules", "__pycache__"}
EXCLUDED_NAMES = {".gitignore", ".DS_Store", "Thumbs.db"}


def iter_files():
    for path in sorted(ROOT.rglob("*")):
        if not path.is_file():
            continue
        relative = path.relative_to(ROOT)
        if any(part in EXCLUDED_PARTS for part in relative.parts):
            continue
        if path.name in EXCLUDED_NAMES or path.suffix == ".pyc":
            continue
        yield path


def main():
    manifest = json.loads((ROOT / "step.plugin.json").read_text(encoding="utf-8"))
    output = ROOT.parent / f"tdai-memory-{manifest['version']}.zip"
    files = list(iter_files())
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in files:
            archive.write(path, path.relative_to(ROOT).as_posix())
    print(f"{output} ({len(files)} files)")


if __name__ == "__main__":
    main()
