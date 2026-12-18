# /// script
# requires-python = ">=3.10"
# dependencies = ["edge-tts>=7"]
# ///
"""Render review-episode JSON files (see README.md) into MP3s with neural TTS.

Usage: uv run scripts/course-audio/render.py <episode.json>... --out DIR [--prefix NAME] [--album TITLE]
       [--narrator VOICE] [--voices VOICE_A,VOICE_B] [--combine MINUTES]
"""
import argparse, asyncio, hashlib, json, re, subprocess, sys, wave
from pathlib import Path

import edge_tts

RATE = 24000  # edge-tts outputs 24 kHz mono
SLOW, NORMAL = "-40%", "-10%"  # target language: a learner-friendly "normal" is still a bit slow
PREFERRED = {  # natural voices per locale; other locales fall back to the first female/male voice listed
    "es-ES": ["es-ES-AlvaroNeural"],
    "zh-CN": ["zh-CN-XiaoxiaoNeural", "zh-CN-YunxiNeural"],
    "en-US": ["en-US-AndrewNeural", "en-US-AvaNeural"],
}
CACHE = Path.home() / ".cache" / "course-audio"


def plan(ep, narrator, a, b):
    """The episode as a flat list of (voice, rate, text) clips and ("pause", seconds) / ("pause-after", factor)."""
    out = []

    def say(text, gap=0.6):  # narration: [[...]] spans are read by the target voice
        for i, part in enumerate(re.split(r"\[\[(.+?)\]\]", text)):
            if re.search(r"\w", part):  # skip bare punctuation left between quotes
                out.append((a if i % 2 else narrator, NORMAL if i % 2 else "+0%", part.strip()))
        out.append(("pause", gap))

    def target(text, voice=a, rate=NORMAL, gap=0.8):
        out.append((voice, rate, text))
        out.append(("pause", gap))

    say(ep["intro"], 1.2)
    if ep.get("items"):
        say(ep.get("itemsIntro", ""), 1.0)
    for it in ep.get("items", []):
        say(it["meaning"], 0.5)
        target(it["say"], rate=SLOW, gap=0)
        out.append(("pause-after", 1.6))  # room to repeat aloud: longer than the slow clip itself
        target(it["say"], gap=0.7)
        if it.get("note"):
            say(it["note"])
        if it.get("example"):
            target(it["example"], gap=0.5)
            say(it["exampleMeaning"], 1.4)
    if ep.get("dialogue"):
        say(ep.get("dialogueIntro", ""), 1.0)
        voices = {}
        for line in ep["dialogue"]:  # line by line with its meaning, then straight through
            v = voices.setdefault(line["speaker"], [a, b][len(voices) % 2])
            target(line["say"], v, gap=0.5)
            say(line["meaning"], 1.0)
        say(ep.get("dialogueAgain", ""), 1.0)
        for line in ep["dialogue"]:
            target(line["say"], voices[line["speaker"]], gap=0.7)
        out.append(("pause", 1.0))
    if ep.get("quiz"):
        say(ep.get("quizIntro", ""), 1.0)
        for q in ep["quiz"]:
            say(q["ask"], 4.5)  # think time
            target(q["answer"], gap=1.6)
    say(ep.get("outro", ""), 0.5)
    return [c for c in out if c[0] in ("pause", "pause-after") or c[2]]


async def tts(voice, rate, text, sem):
    path = CACHE / (hashlib.sha256(f"{voice}\n{rate}\n{text}".encode()).hexdigest()[:24] + ".wav")
    if path.exists():
        return path
    async with sem:
        for attempt in range(4):
            try:
                mp3, tmp = path.with_suffix(".mp3"), path.with_suffix(".tmp.wav")
                await edge_tts.Communicate(text, voice, rate=rate).save(str(mp3))
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", mp3, "-ac", "1", "-ar", str(RATE), tmp], check=True)
                tmp.rename(path)  # never cache a half-written clip
                mp3.unlink()
                return path
            except Exception as e:  # the service drops connections now and then
                if attempt == 3:
                    raise RuntimeError(f"TTS failed for {voice}: {text[:60]!r}") from e
                await asyncio.sleep(2 ** attempt)


def frames(path):
    with wave.open(str(path)) as w:
        return w.readframes(w.getnframes())


def silence(seconds):
    return b"\0\0" * int(RATE * seconds)


async def render(ep, out_mp3, tags, voices):
    clips = plan(ep, *voices)
    sem = asyncio.Semaphore(6)
    unique = list(dict.fromkeys(c for c in clips if c[0] not in ("pause", "pause-after")))  # one fetch per repeated line
    files = dict(zip(unique, await asyncio.gather(*(tts(*c, sem) for c in unique))))
    pcm, last = bytearray(), b""
    for c in clips:
        if c[0] == "pause":
            pcm += silence(c[1])
        elif c[0] == "pause-after":
            pcm += silence(max(2.0, len(last) / 2 / RATE * c[1]))
        else:
            last = frames(files[c])
            pcm += last
    raw = out_mp3.with_suffix(".wav")
    with wave.open(str(raw), "wb") as w:
        w.setnchannels(1), w.setsampwidth(2), w.setframerate(RATE), w.writeframes(bytes(pcm))
    meta = [x for k, v in tags.items() if v for x in ("-metadata", f"{k}={v}")]
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", raw, "-af", "loudnorm=I=-16:TP=-1.5", "-ar", "44100",
                    "-b:a", "96k", *meta, "-id3v2_version", "3", out_mp3], check=True)
    raw.unlink()
    return len(pcm) / 2 / RATE


async def pick_voices(lang, speech, narrator, pair):
    listed = await edge_tts.list_voices()
    def first(locale, gender):
        return next(v["ShortName"] for v in listed if v["Locale"] == locale and v["Gender"] == gender)
    n = narrator or PREFERRED.get(lang, [first(lang, "Male")])[0]
    ab = pair.split(",") if pair else PREFERRED.get(speech, [first(speech, "Female"), first(speech, "Male")])
    return n, ab[0], ab[1] if len(ab) > 1 else ab[0]


async def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("episodes", nargs="+", type=Path)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--prefix", default="review")
    p.add_argument("--album", default="")
    p.add_argument("--narrator")
    p.add_argument("--voices", help="target-language voices A,B (B is the second dialogue speaker)")
    p.add_argument("--combine", type=float, default=60, help="also write one all-episodes MP3 when the total is under N minutes")
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    made = []
    for n, f in enumerate(sorted(a.episodes), 1):
        ep = json.loads(f.read_text())
        voices = await pick_voices(ep.get("lang", "es-ES"), ep.get("speech", "zh-CN"), a.narrator, a.voices)
        mp3 = a.out / f"{a.prefix}-{f.stem}.mp3"
        track = int(f.stem.split("-")[0]) if f.stem.split("-")[0].isdigit() else n  # NN- prefix = level number
        secs = await render(ep, mp3, {"title": ep["title"], "album": a.album, "artist": a.album, "track": track, "genre": "Speech"}, voices)
        made.append((mp3, secs, ep["title"]))
        print(f"{mp3.name}  {secs / 60:.1f} min  ({', '.join(voices)})", flush=True)
    (a.out / f"{a.prefix}.m3u").write_text("#EXTM3U\n" + "".join(f"#EXTINF:{int(s)},{t}\n{m.name}\n" for m, s, t in made))
    total = sum(s for _, s, _ in made)
    if len(made) > 1 and total < a.combine * 60:
        lst = a.out / ".concat.txt"
        lst.write_text("".join(f"file '{m.resolve()}'\n" for m, _, _ in made))
        both = a.out / f"{a.prefix}-all.mp3"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy",
                        "-metadata", f"title={a.album or a.prefix} (all)", "-metadata", f"album={a.album}", "-id3v2_version", "3", both], check=True)
        lst.unlink()
        print(f"{both.name}  {total / 60:.1f} min")
    print(f"total {total / 60:.1f} min in {len(made)} episodes")


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
