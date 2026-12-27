"""Exercise the offline packer without npm, the MoonBit SDK, or network access."""
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent


class PortableEditor(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.editor = Path(temp.name) / "moonbit"
        self.editor.mkdir()
        for pattern in ("*.mbt", "moon.*", "package-lock.json", "make-portable.mjs",
                        "playground.*", "example.json", "card.json", "frontend.mjs", "linked-zip.mjs", "offline.py"):
            for src in ROOT.glob(pattern):
                shutil.copyfile(src, self.editor / src.name)
        shutil.copytree(ROOT / "portable", self.editor / "portable")
        self.out = self.editor / "review.html"

    def run_packer(self, *args):
        env = dict(os.environ, RATTLEBUILD=str(ROOT.parent))
        env.pop("MOON_HOME", None)
        return subprocess.run([sys.executable, "-I", "-S", "offline.py", *args, "review.html"],
                              cwd=self.editor, env=env, capture_output=True, text=True)

    def test_clean_build_and_no_overwrite(self):
        result = self.run_packer("--portable")
        self.assertEqual(result.returncode, 0, result.stderr)
        page = self.out.read_text(encoding="utf-8")
        for token in ("connect-src 'none'", "script-src 'sha256-", "Guy Bedford",
                      "MoonBit core", "OpenAI Codex"):
            self.assertIn(token, page)
        self.assertNotIn('src="./playground.mjs"', page)
        self.out.write_bytes(b"keep")
        self.assertNotEqual(self.run_packer("--portable").returncode, 0)
        self.assertEqual(self.out.read_bytes(), b"keep")

    def test_launch_from_another_directory(self):
        # Inputs come from the tool's directory, but the output belongs to the caller.
        self.assertEqual(self.run_packer("--portable").returncode, 0)
        caller = self.editor.parent / "空 白"
        caller.mkdir()
        (caller / "playground.html").write_text("decoy", encoding="utf-8")
        upstream = self.editor.parent / "base"
        for name in ("dist", "licenses"):
            shutil.copytree(ROOT.parent / name, upstream / name)
        for name in ("LICENSE", "NOTICE", "index.mjs"):
            shutil.copyfile(ROOT.parent / name, upstream / name)
        env = dict(os.environ, RATTLEBUILD="../base")
        env.pop("MOON_HOME", None)
        run = [sys.executable, "-I", "-S", "../moonbit/offline.py", "--portable", "预览.html"]
        result = subprocess.run(run, cwd=caller, env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((caller / "预览.html").read_bytes(), self.out.read_bytes())
        self.assertFalse((self.editor / "预览.html").exists())
        self.assertEqual((caller / "playground.html").read_text(encoding="utf-8"), "decoy")

    def test_invalid_input_leaves_no_file(self):
        result = self.run_packer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--portable", result.stderr)
        self.assertFalse(self.out.exists())
        for name, reason in [("graph.mbt", "sources changed"), ("new.mbt", "sources changed"),
                             ("portable/linker.mjs", "hash mismatch"),
                             ("portable/lexer.mjs", "hash mismatch"),
                             ("portable/NOTICES.txt", "hash mismatch")]:
            with self.subTest(file=name):
                path = self.editor / name
                path.write_bytes(b"changed")
                result = self.run_packer("--portable")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(reason, result.stderr)
                self.assertFalse(self.out.exists())
                if (ROOT / name).exists():
                    shutil.copyfile(ROOT / name, path)
                else:
                    path.unlink()


if __name__ == "__main__":
    unittest.main()
