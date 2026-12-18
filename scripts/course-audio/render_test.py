# /// script
# dependencies = ["edge-tts>=7"]
# ///
"""uv run scripts/course-audio/render_test.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from render import plan  # noqa: E402

ep = {"intro": "Hola, esto es [[音乐]].", "items": [{"meaning": "Música.", "say": "音乐", "example": "我喜欢音乐。", "exampleMeaning": "Me gusta."}],
      "dialogue": [{"speaker": "A", "say": "你好！", "meaning": "Hola."}, {"speaker": "B", "say": "你好。", "meaning": "Hola."}],
      "quiz": [{"ask": "¿Música?", "answer": "音乐"}]}
clips = plan(ep, "N", "A", "B")
said = [(c[0], c[2]) for c in clips if c[0] not in ("pause", "pause-after")]
assert said[:3] == [("N", "Hola, esto es"), ("A", "音乐"), ("N", "Música.")], said[:3]  # [[...]] goes to the target voice
assert ("B", "你好。") in said and ("A", "你好！") in said  # second speaker gets voice B
assert any(c[0] == "pause-after" for c in clips)  # room to repeat after the slow word
assert all(c[2] for c in clips if c[0] not in ("pause", "pause-after"))  # missing optional texts are dropped
print("ok")
