# Course review audio

Turns any Questie course into hands-free review episodes (MP3), one per level, for listening on the go.

Each episode has:

1. A short intro in the course language (`lang`).
2. Key words and phrases. For each one: its meaning, then the target-language (`speech`) form said slowly, a pause to repeat it, the form at a learner-friendly speed, an example sentence and the example's translation.
3. A dialogue read by two voices, line by line with translations, then read again straight through.
4. A recall quiz: a prompt, a pause to think, then the answer.

## Steps

```sh
# 1. Write one episode script per level with the server's AI provider (needs AI_API_KEY; AI_BASE_URL and AI_MODEL as in site/src/content/docs/self-host/config.md). Existing files are skipped, so hand edits survive.
npx tsx --env-file=.env scripts/course-audio/episodes.ts courses-private/<id>/course.ts --out /tmp/<id>-audio --levels 1-6

# 2. Render them (needs uv and ffmpeg). Repeated runs reuse cached clips from ~/.cache/course-audio.
uv run scripts/course-audio/render.py /tmp/<id>-audio/*.json --out /tmp/<id>-audio/mp3 --prefix <id>-review --album "<Course title>"
```

`render.py` writes `<prefix>-<NN>-<level-id>.mp3` with ID3 title, album and track tags, a `<prefix>.m3u` playlist, and `<prefix>-all.mp3` when all episodes together last under `--combine` minutes (default 60).

## Voices

The voices are Microsoft neural voices through [edge-tts](https://github.com/rany2/edge-tts), with no key. The defaults for each locale are in `PREFERRED` in `render.py`, for example `es-ES-AlvaroNeural` narrating and `zh-CN-XiaoxiaoNeural` / `zh-CN-YunxiNeural` for Mandarin. Other locales use the first female and male voice listed. Override them with `--narrator` and `--voices A,B` (`uvx --from edge-tts edge-tts --list-voices` lists them all).

## Episode format

Plain JSON, so you can also write or fix episodes by hand:

```json
{
  "title": "Lesson 1 · Hobbies", "lang": "en-US", "speech": "zh-CN",
  "intro": "…", "itemsIntro": "…",
  "items": [{ "meaning": "Music.", "say": "音乐", "note": "Optional tip, may quote [[快乐]].", "example": "我很喜欢听音乐。", "exampleMeaning": "I really like listening to music." }],
  "dialogueIntro": "…", "dialogue": [{ "speaker": "A", "say": "你的爱好是什么？", "meaning": "What is your hobby?" }], "dialogueAgain": "…",
  "quizIntro": "…", "quiz": [{ "ask": "How do you say: I have to go?", "answer": "我得走了。" }],
  "outro": "…"
}
```

Narration fields are read by the narrator voice. To quote the target language inside them, wrap a whole word or phrase in `[[…]]`. Avoid quoting a single character, because the voice has to guess its reading.

Tests: `npx vitest run scripts/course-audio` and `uv run scripts/course-audio/render_test.py`.
