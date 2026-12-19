# /// script
# dependencies = ["edge-tts>=7"]
# ///
"""uv run scripts/course-audio/render_test.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from render import plan  # noqa: E402

ep = {"intro": "Hi, this is [[音乐]].", "items": [{"meaning": "Music.", "say": "音乐", "example": "我喜欢音乐。", "exampleMeaning": "I like it."}],
      "dialogue": [{"speaker": "A", "say": "你好！", "meaning": "Hello."}, {"speaker": "B", "say": "你好。", "meaning": "Hello."}],
      "quiz": [{"ask": "Music?", "answer": "音乐"}]}
clips = plan(ep, "N", "A", "B")
said = [(c[0], c[2]) for c in clips if c[0] not in ("pause", "pause-after")]
assert said[:3] == [("N", "Hi, this is"), ("A", "音乐"), ("N", "Music.")], said[:3]  # [[...]] goes to the target voice
assert ("B", "你好。") in said and ("A", "你好！") in said  # second speaker gets voice B
assert any(c[0] == "pause-after" for c in clips)  # room to repeat after the slow word
assert all(c[2] for c in clips if c[0] not in ("pause", "pause-after"))  # missing optional texts are dropped
print("ok")
