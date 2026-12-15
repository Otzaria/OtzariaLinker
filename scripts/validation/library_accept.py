"""
Runs the library's OWN acceptance check (otzaria-library .github/scripts/validate_manual_links_refs.py: the byte contract, the
shape of ref_1/ref_2 and the Sefaria-ownership rule of ref_2, which the weekly sync enforces) on links files this tool exported.
The library clone is read only: its module is imported and its two snapshots (.github/data) are read, nothing is written there
(no bytecode either). The files are the tool's output, in a layout `<root>/links/<book>_links.json` under <workspace>.

    py -3 -I scripts/validation/library_accept.py <library clone> <workspace of exported files> [out.json]

Exit status 0 when every file passes; the problems are printed (and written to out.json when given).
"""
import importlib.util
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.stdout.reconfigure(encoding="utf-8")


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print(__doc__)
        return 2
    library = Path(argv[1]).resolve()
    workspace = Path(argv[2]).resolve()
    script = library / ".github" / "scripts" / "validate_manual_links_refs.py"
    spec = importlib.util.spec_from_file_location("validate_manual_links_refs", script)
    if spec is None or spec.loader is None:
        raise SystemExit(f"cannot load {script}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["validate_manual_links_refs"] = module
    spec.loader.exec_module(module)

    sefaria = module.sefaria_he_titles(library)
    prefixes = module.ref_prefixes(library)
    if sefaria is None:
        raise SystemExit("the library has no .github/data/sefaria_he_titles.txt: the ref_2 ownership rule cannot be checked")
    files = sorted(p for p in workspace.rglob("*_links.json") if p.is_file())
    problems: dict[str, list[str]] = {}
    for f in files:
        rel = f.relative_to(workspace).as_posix()
        found = module.check_file(workspace, rel, sefaria, prefixes)
        if found:
            problems[rel] = found
    summary = {
        "files": len(files),
        "sefariaTitles": len(sefaria),
        "refPrefixes": len(prefixes or {}),
        "filesWithProblems": len(problems),
        "problems": sum(len(v) for v in problems.values()),
    }
    print(json.dumps(summary, ensure_ascii=False))
    for rel, found in list(problems.items())[:40]:
        for p in found[:5]:
            print(f"  {rel}: {p}")
    if len(argv) > 3:
        Path(argv[3]).write_text(json.dumps({"summary": summary, "problems": problems}, ensure_ascii=False, indent=1), encoding="utf-8")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
