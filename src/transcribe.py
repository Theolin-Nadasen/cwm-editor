"""Word-level transcription for cwmeditor.

Prefers faster-whisper (4-8x faster than openai-whisper, same accuracy),
falls back to openai-whisper if it is the only one installed.
"""
import argparse
import json
import sys


def _normalise(word):
    return word.strip()


def _gpu_summary():
    try:
        import subprocess

        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total,memory.free", "--format=csv,noheader"],
            stderr=subprocess.DEVNULL,
            timeout=5,
        )
        lines = [line.strip() for line in out.decode("utf-8", "ignore").splitlines() if line.strip()]
        return "; ".join(lines) if lines else None
    except Exception:  # noqa: BLE001 - nvidia-smi is optional
        return None


def with_faster_whisper(path, size, device, language, prompt=None):
    from faster_whisper import WhisperModel

    attempts = []
    if device in ("auto", "cuda"):
        # Try the smaller CUDA compute types first: a 6 GB card may not fit
        # float16 for medium models, and int8_float16 still uses the GPU.
        attempts.extend(
            [("cuda", "float16"), ("cuda", "int8_float16"), ("cuda", "int8")]
        )
    attempts.append(("cpu", "int8"))

    gpu = _gpu_summary()
    if gpu:
        print(f"GPU: {gpu}", file=sys.stderr)
    elif device in ("auto", "cuda"):
        print("No NVIDIA GPU info from nvidia-smi; CUDA attempts may fail", file=sys.stderr)

    last_error = None
    for dev, compute in attempts:
        try:
            if dev == "cuda":
                print(f"loading {size} on {dev}/{compute}", file=sys.stderr)
            model = WhisperModel(size, device=dev, compute_type=compute)
            transcribe_kwargs = dict(
                word_timestamps=True,
                vad_filter=True,
                language=None if language in (None, "", "auto") else language,
            )
            if prompt:
                transcribe_kwargs["initial_prompt"] = prompt
                transcribe_kwargs["hotwords"] = prompt
            try:
                segments, info = model.transcribe(path, **transcribe_kwargs)
            except TypeError:
                # Older faster-whisper builds do not accept hotwords.
                transcribe_kwargs.pop("hotwords", None)
                segments, info = model.transcribe(path, **transcribe_kwargs)
            out = []
            text_parts = []
            for index, seg in enumerate(segments):
                words = [
                    {
                        "word": _normalise(w.word),
                        "start": round(w.start, 3),
                        "end": round(w.end, 3),
                        "probability": round(getattr(w, "probability", 1.0), 4),
                    }
                    for w in (seg.words or [])
                    if _normalise(w.word)
                ]
                out.append(
                    {
                        "id": index,
                        "start": round(seg.start, 3),
                        "end": round(seg.end, 3),
                        "text": seg.text.strip(),
                        "words": words,
                    }
                )
                text_parts.append(seg.text.strip())
            backend = f"faster-whisper/{dev}/{compute}"
            if dev == "cpu":
                print(
                    "WARNING: running on CPU int8; transcription may be very slow. "
                    "Free GPU memory or use a smaller --model.",
                    file=sys.stderr,
                )
            print(f"{backend}: {len(out)} segments, {sum(len(s['words']) for s in out)} words", file=sys.stderr)
            return out, " ".join(text_parts), info.language, info.duration, backend
        except Exception as error:  # noqa: BLE001 - fall through to the next device
            last_error = error
            print(f"faster-whisper {dev}/{compute} failed: {error}", file=sys.stderr)
    raise last_error


def with_openai_whisper(path, size, language, prompt=None):
    import whisper

    print("WARNING: faster-whisper unavailable; openai-whisper runs on CPU and is much slower", file=sys.stderr)
    model = whisper.load_model(size, device="cpu")
    result = model.transcribe(
        path,
        word_timestamps=True,
        verbose=False,
        language=None if language in (None, "", "auto") else language,
        initial_prompt=prompt or None,
    )
    out = []
    for index, seg in enumerate(result.get("segments", [])):
        words = [
            {
                "word": _normalise(w.get("word", "")),
                "start": round(w.get("start", 0.0), 3),
                "end": round(w.get("end", 0.0), 3),
                "probability": round(w.get("probability", 1.0), 4),
            }
            for w in seg.get("words", [])
            if _normalise(w.get("word", ""))
        ]
        out.append(
            {
                "id": index,
                "start": round(seg.get("start", 0.0), 3),
                "end": round(seg.get("end", 0.0), 3),
                "text": seg.get("text", "").strip(),
                "words": words,
            }
        )
    return out, result.get("text", "").strip(), result.get("language", "en"), None, "openai-whisper/cpu"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("audio")
    parser.add_argument("--out", required=True)
    parser.add_argument("--model", default="base")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--language", default="en")
    parser.add_argument("--prompt", default="")
    parser.add_argument("--glossary", default="")
    args = parser.parse_args()

    prompt_parts = [part.strip() for part in [args.prompt, args.glossary] if part and part.strip()]
    prompt = ". ".join(prompt_parts) or None

    try:
        segments, text, language, duration, backend = with_faster_whisper(
            args.audio, args.model, args.device, args.language, prompt=prompt
        )
    except ImportError:
        segments, text, language, duration, backend = with_openai_whisper(
            args.audio, args.model, args.language, prompt=prompt
        )

    if duration is None:
        duration = segments[-1]["end"] if segments else 0.0

    payload = {
        "source": args.audio,
        "duration": duration,
        "language": language,
        "text": text,
        "segments": segments,
        "backend": backend,
    }
    with open(args.out, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2)
    print(
        f"{backend}: {len(segments)} segments, "
        f"{sum(len(s['words']) for s in segments)} words -> {args.out}",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
